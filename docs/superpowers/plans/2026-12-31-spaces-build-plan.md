# Fly, Lean Storage and Spaces: Build Plan

> **For agentic workers:** work inline (superpowers:executing-plans), no subagents. Tick a box when its step is done and tested.

**Goal:** Free flight, marks that take about 45 bytes instead of 340, and spaces as small shapes of their own, in four releases that can each go live alone.

**Architecture:** Old marks are sealed 256 at a time into compressed blocks; new, flagged, removed and 3D marks stay ordinary rows. A mark that has to change is taken out of its block first and is an ordinary row again, so moderation code keeps working. Spaces are sheet trees of their own on top of this storage.

**Tech Stack:** Node 22, `node:sqlite`, `node:zlib` (Brotli), no npm packages.

**Spec:** `docs/superpowers/specs/2026-12-31-spaces-and-free-roam-design.md`

## Global Constraints

- AGENTS.md applies: `dev` only, never push, tests pass before each commit, version bump, STATUS.md, What's New, `CACHE_NAME`.
- `dev` is ready for release at all times. Unfinished work lives in a worktree on a `wip/` branch.
- Database changes are tried on a copy first; the server makes a backup itself before it changes the live file.
- Files stay at about 300 lines. Text on the page: American, short, plain.

## Who does what

| Release | What | Thread |
|---|---|---|
| v1.8.0 | Fly | main thread (`volume-*`, `solid-*`, `space-air`) |
| v1.9.0 | Lean storage (tasks 1 to 6) | storage thread (`src/`, `public/shared/lean.js`) |
| v2.0.0 | Spaces: server | storage thread |
| v2.0.0 | Spaces: picture, placing, entering | main thread, after Fly |
| v2.1.0 | Unlocks, allowance, shared ink | storage thread; dashboard and dialogs main thread |

## Budget

Each task ends in a commit, so a usage limit costs at most one task. Order of worth if time is short: Fly, storage, spaces, unlocks. Checks: only the test files of the task while working; all unit tests and the affected e2e parts once per release.

## Measured (636,259 marks, copy of the live database)

| | Bytes per mark |
|---|---|
| Today, with indexes | 340 |
| Points alone | 88 |
| Sealed, grid 0.25 px, tolerance 0.15 px, 64 pressure steps | 42 |
| Sealed, 0.5 px, 0.3 px, 16 steps: corners visibly rounder, **not used** | 31 |

Chosen: grid 0.25 px, tolerance 0.1 px, 64 steps. About 45 bytes, so 1 GB holds about 20 million marks. Pixels are those of the zoom the mark was drawn at.

## Review Focus

- A mark drawn with an old page (not on the new grid) is sealed: it must look the same, not fail.
- Undo or a moderator's removal of a mark that was sealed a second ago: must work, and the mark must not appear twice.
- The server is stopped in the middle of sealing: no mark lost, none doubled.
- A visitor moves the map while a big sheet is being sealed: no pause above 50 ms.
- Marks far from the center (2^30) or at the deepest zoom keep their place to 0.25 px.

---

## v1.9.0 Lean storage

### Task 1: Lean geometry (`public/shared/lean.js`, `test/lean.test.js`)

**Produces:** `leanMark(mark) -> mark` and `isLean(mark) -> boolean`; a mark is `{ brush, width, opacity, ox, oy, q, points: [{x, y, p}] }`, the result has the same fields plus `pts: Uint8Array`.

Rules: `q = 2^(-z/32) / 8` with whole `z`; origin on a power-of-two grid no coarser than `2q`; point offsets even numbers of `q` (0.25 px); pressure one of 64 steps of 0..255; width in steps of 1/64 octave; opacity in 1/100. Points are left out only while the *drawn* curve (midpoint curve of `rng.js`) stays within 0.1 px. Textured brushes keep all their points, because their grain follows them.

- [ ] Tests: `leanMark` twice gives the same bytes; every spot of the drawn curve moves by at most 0.3 px in all; corners of a square stay within 0.3 px; a dot stays a dot; origin 2^30 and zoom 12 work; textured brushes keep their number of points.
- [ ] Implement, run `node --test test/lean.test.js`, commit.

### Task 2: Blocks (`src/mark-block.js`, `test/mark-block.test.js`)

**Consumes:** lean marks. **Produces:** `packMarks(rows) -> Buffer`, `unpackMarks(buffer) -> rows`. Rows have the columns of `strokes`; `extent`, `bytes`, `ink` and the box are worked out again when unpacking (`minx..maxy` included).

First byte is the version (1). One column after another: varints, dictionaries for people, brush and color, seed only for textured brushes, then Brotli (quality 9, chosen by time).

- [ ] Tests: 256 mixed marks come back equal in every column; people as numbers or NULL; author names in any script; a damaged buffer throws; under 60 bytes per mark for a made-up drawing.
- [ ] Implement, measure on the copy with `scripts/measure-blocks.js`, commit.

### Task 3: Store (`src/mark-store.js`, `test/mark-store.test.js`, `src/db.js`)

Tables: `mark_blocks(id, canvas_id, first_id, last_id, n, left, minx, maxx, miny, maxy, min_q, max_q, min_at, max_at, people)` and `mark_block_data(id, data, out)`; `out` is one bit per mark that has been taken out.

**Produces:** `marksFor(dbCtx)` with
- `seal(canvasId, before) -> number`: up to 256 of the oldest plain marks (older than 10 minutes, not removed, not flagged, not 3D, not reported) become one block, in one transaction;
- `takeOut(ids)`: ordinary rows again, with their old ids and `strokes_rt` lines; inside the caller's transaction;
- `byIds(ids) -> rows`, `inBox(canvasId, box, qMin, qMax, limit) -> rows` (newest first), `after(canvasId, id, limit) -> rows` (rising ids, `strokes` and blocks together), `each(canvasId, fn)`;
- unpacked blocks are kept in memory up to 16 MB.

- [ ] Tests: seal, then `after` gives the same marks in the same order; `takeOut` then remove, restore and flag work; a second `takeOut` does nothing; sealing again after a restore; an error inside `seal` leaves all as it was.
- [ ] Implement, commit.

### Task 4: All readers use the store

Every statement that reads `strokes` must see sealed marks: `spatial-index.js` (loading, `readRows`), `strokes.js` (undo, remove, restore, session removal), `safety.js` and `safety-scan.js` (neighbors, artist's newest marks), `flagged.js`, `flag-reviews.js`, `drawing-reports.js` (`takeOut` first), `contributors.js`, `stats.js`, `reports.js`, `canvas-file.js` (export, delete), `outer.js`, `dives.js`, `claims.js`, `face-cast.js`, `canvases.js`.

- [ ] A test helper seals everything after each write when `SEAL=1` is set; `SEAL=1 node --test test/*.test.js` must pass as well as the plain run.
- [ ] Move the readers over file by file, commit.

### Task 5: Sealing in the background, move of the old marks

- [ ] `src/sealer.js`: one block per step, a pause between steps, only while nobody waits; stops cleanly with the server. Backup before the first run (`pre-1.9`). After the first full run the file is made smaller once with `VACUUM`, only if twice its size is free on the disk.
- [ ] Pages send lean marks (`public/js/input.js` calls `leanMark`), so nothing changes when a mark is sealed.
- [ ] Try on a copy: count, picture of 6 places before and after, time, file size. Write the numbers into STATUS.md.

### Task 6: Real bytes and memory

- [ ] `src/room.js`: `usedBytes(rootId)` = blocks + ordinary marks × 340; the dashboard shows it as "Room used"; a canvas closes at 300 MB of real bytes. Existing canvases keep their old limit until they close.
- [ ] `spatial-index.js`: limit by bytes (400 MB) instead of 500,000 marks and 64 sheets; the sheet unused for longest goes first; test with small limits.
- [ ] Backups: keep the newest 3 the server made itself; check for free disk space first.
- [ ] Release v1.9.0.

## v2.0.0 Spaces (own detailed plan after v1.9.0)

- [ ] Server: `spaces(id, root_id, parent_id, owner_id, solid, sheet_id, x, y, z, r, public, bg, created_at, removed_at)`, `space_members`, `canvases.space_id`; one function `mayDraw(space, user) -> { ok, pays }` for all ways to draw; placing refused where similar or smaller drawings touch, deeper than 5, or outside zoom ≥ 0; one free Flat space per account; old claims code goes.
- [ ] Page: placing with a preview, up to 12 spaces drawn in detail, entering and leaving, whitelist and Public switch, background, deleting with 10 minutes to undo.

## v2.1.0 Unlocks, allowance, shared ink (own detailed plan after v2.0.0)

- [ ] Progress = shared ink + 2 × ink in own spaces. Price of the next shape = 500,000 × faces × (1 + empty faces / all faces). Order Flat, Tetra, Cube, Octa, Dodeca, Icosa.
- [ ] 2 MB guaranteed per account, up to 50 MB, quiet accounts lend after 90 days, warning at 80%.
- [ ] Shared ink per hour = 15 million / average active artists of 7 days, between 300,000 and 3 million. No ink limit in own spaces.
