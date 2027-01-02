# Infinite Canvas: blueprint

A shared, endless drawing surface. Anyone can leave a mark. When the canvas fills up (or the master
closes it) it is complete: everyone can look, nobody can draw. The master starts the next one.
Past canvases live in the Gallery.

Zero npm dependencies: Node 22 `http`, `node:sqlite`, `node:crypto`, plain ES modules, Canvas 2D,
Server-Sent Events. No build step. Keep files under ~300 lines; keep data tables apart from logic.
UI text: American spelling, short, plain.

## 1. Files

```
server.js                 start-up, graceful shutdown; exports createApp({env, dataDir, now}) for tests
src/config.js             env parsing + every LIMIT below as one frozen object
src/db.js                 schema, prepared statements, migrations (canvases/3D sheets, strokes, moderators, invites, safety, posts, users, bookmarks)
src/canvases.js           lifecycle: start, schedule, close, fill, status, timeRange, 3D child sheets
src/strokes.js            validate, store, tile query, remove, restore (cross-sheet aware)
src/mark-store.js         the one place that reads and changes marks, packed or not
src/block-cache.js        unpacked blocks, and the ids and boxes of the others
src/mark-block.js         packs 512 old marks into one small block and back
src/mark-queries.js       the statements of db.js that read marks, made to see packed ones too
src/sealer.js             packs old marks in the background
src/echoes.js             server-side buried-drawing echo extraction
src/spatial-index.js      answers for tiles and faces from memory, changed in place as people draw; keeps finished answers
src/stroke-pack.js        the strokes of one sheet in typed arrays, about 230 bytes each, ready to send
src/stroke-lod.js         fewer points for strokes that are tiny on screen
src/answers.js            long lists (contributors, flagged) kept packed until a mark is removed or hidden
src/spatial-grid.js       extent-tiered 2D spatial hash accelerator for 150k+ stroke canvases
src/safety.js             authoritative server-side Safe Mode & Hate Symbol classifier + moderator Mark Safe / Mark NSFW overrides
src/space-strokes.js      3D brush strokes: save, load around a point, sort by viewing direction for Safe Mode
src/reports.js            dashboard numbers and the contributors list, worked out in a worker thread on a big canvas
src/canvas-file.js        one canvas as a file: export, and import as a closed canvas
src/safety-scan.js        start-up rescan after a detector change, in a worker thread so start-up never waits
src/spaces.js             spaces: who may draw, place and erase there, what is in the way, finding a free place, moving, giving back, purging
src/space-unlocks.js      the ink of each account, and the shapes it opens   src/space-room.js  how much room the spaces of one person may take up
src/ink-pace.js           public ink by the number of people who usually draw
src/space-routes.js       their public API, and the news to open pages   (moderators: list, send out, delete in moderation-api.js)
src/clear-canvas.js       removes a canvas with all its sheets and everything that belongs to their marks
src/flag-events.js        broadcasts flag changes and tells only the artist (`my-flags`)
src/flag-reviews.js       an artist's own hidden drawings and their review requests
src/drawing-reports.js    "Report a Drawing": anybody's reports, joined per drawing with a count, and the answers to them
src/my-drawings.js        what one person drew on a canvas and in its spaces, for My Drawings
src/drawings.js           which marks belong to a tapped one: the mark, its figure or word, or everything by that hand around it
src/report-trust.js       how much a report counts, by how moderators answered earlier ones of the same visitor or network
src/report-news.js        moderators hear about reports: number in the menu, live message, notifications per device
src/web-push.js           Web Push without a library (RFC 8291/8292), only to the push services of browsers
src/moderation-api.js     mark-safe, mark-nsfw, whole drawing, review and report routes shared by both portals
src/flagged.js            per-sheet cached server-flag review feed for Master & Moderator portals
src/stats.js              cached anonymous drawing analytics (Ink Over Time, live unique painters, returning sessions)
src/contributors.js       smart spatial+scale+time drawing grouping & anonymous/named contributor attribution
src/posts.js              Master fresh-visit announcements & What's New user-facing patch notes
src/budget.js             session + IP limits (IPv6 /64 + IPv4-mapped normalized)
src/auth.js               master, moderator & user auth (scrypt), anonymous pid cookie, scoped IPv6 lockouts, origin check
src/sign-ins.js           who is signed in: hashed tokens in the database, renewed while somebody keeps coming back
src/events.js             root-routed SSE hub (stroke, sheet, remove, restore, flags, status, closed, started, live painter count)
src/routes.js             public routing, static files, dispatch to user, master & moderator routes
src/user-routes.js        optional public accounts (/login, /signup, /api/me, /api/auth/*, /api/bookmarks)
src/admin-routes.js       master /master* & legacy /admin* routes, moderator/invite management, stats, posts
src/master-init.js        the owner chooses a username once at /master/init
src/names.js              which account names are allowed (plain ASCII only)
src/dives.js              Z-Axis strokes: chains of slices, one per depth
src/space-strokes.js      3D brush strokes: checking, saving, finding   src/face-cast.js  which of them a face shows
src/mod-routes.js         moderator /mod* routes, invite redemption, stats, flagged feed, stroke remove/restore/mark-safe
src/http-utils.js         security headers, gzip, body parsing (16 KB public / 512 KB moderation), safe static serving
public/index.html         live canvas          public/gallery.html   list of past canvases
public/view.html          one past canvas      public/whats-new.html user-facing patch notes & announcements
public/login.html         the one sign-in page for artists, moderators and the owner (css/auth.css, js/login.js)
public/manifest.webmanifest + public/sw.js + public/icons/icon-{192,512}.png   installable web app (PWA)
public/logo.svg           brand lockup         public/favicon.svg    neutral tab icon
public/shared/solids.js   exact Platonic solid geometry and face keys (see BLUEPRINT-3D.md)
public/shared/space-layout.js  where the shapes float, the space camera, landing and snapping (pure math)
public/js/solid-state.js  which shape and face is open, its sheet, a camera per face; remembers the last shape
public/js/solid-controller.js loads the volume and All Shapes on first use, and passes keys, taps and links to them
public/shared/volume-math.js  the volume: walls that show every canvas of a shape around the same X, Y, Z; drawings nested by size
public/shared/volume-look.js  how the open volume is seen: perspective, planes, and where 3D drawings lie in it
public/js/volume-view.js  Face | Free | Fly inside the volume: turns, landing, the flight to Origin   volume-scene.js paints it
public/js/volume-fly.js   Fly: where the eye is, looking around, held keys, the nearest face
public/js/zoom-shapes.js  a shape for every whole Z that the person zooms through, in the volume and (Guides) on a face
public/shared/keep-turns.js  keeps corners sharp when points of a line are left out
public/js/volume-gl.js    puts the pictures of the walls on planes in perspective (WebGL 2; without it the volume is seen straight on)
public/js/volume-ends.js  both ends of a flight are the flat canvas itself, so nothing moves when a turn lands
public/js/volume-layers.js  the pictures on its walls: loading, sorting into sheets of glass, painting bit by bit
public/js/volume-controls.js  pointer, wheel and keys there   leave-guard.js asks before zooming out leaves the canvas
public/js/volume-spinner.js the small shape in the corner that turns the big one, with the Face | Free | Fly switch
public/js/face-number.js  the numbers on the faces of both, like on a spindown die (`faceNumber` in solid-state.js)
public/js/space-view.js   All Shapes: the six shapes in the dark, flights out of and into a canvas   space-scene.js paints it
src/outer.js              the zoom level of the outermost layer of every sheet, shown on the faces in All Shapes
public/shared/shape-bounds.js  the outline of a shape on the screen
public/js/space-controls.js pointer, wheel and keys there   space-hud.js its bottom bar
public/js/space-air.js    everything in the air around the front shape   space-layer.js loads the 3D marks
public/js/space-paint.js  paints 3D marks and finds the one under a finger
public/js/space-brush.js  the 3D brush   space-guide.js its three anchor lines   public/shared/brush-planes.js its planes and what Ctrl and Shift swap   pen-pressure.js shared with input.js
public/js/face-cast.js    3D marks shown on the flat faces   dive-layer.js Z-Axis lines, flat and in space
public/js/drawings-panel.js My Drawings   mark-button.js the bookmark next to Share   spot-list.js the saved spots in the menu
public/js/saved-places.js keeps the spots, in the account or in the browser   api.js one request to the server
public/js/nav-bar.js      move, zoom, Guides, All Shapes   icons.js toolbar icons   size-loupe.js magnifier for the brush size
public/js/face-textures.js bounded <=38 MB face cache
public/js/contributors-panel.js Gallery Contributors drawer   public/js/whats-new.js What's New feed & unread badges
public/js/visit-gate.js   18+ prompt (only when turning Safe Mode off) & Master fresh-visit announcements   public/js/pwa.js SW registration & install prompt
public/js/account-hud.js  the one menu in the top right corner of every public page
public/js/ascii-infinity.js the infinity track on the sign-in page, blue turning to purple along the loop
public/js/camera.js       pan/zoom & 3D coords public/js/renderer.js stage + background + glints
public/js/bg-smooth.js    WebGL/CPU C2 B-spline + IGN background de-banding (leaves background.js untouched)
public/js/tiles.js        tile streaming LRU   public/js/tile-draw.js progressive rasterizer + compositor
public/js/tile-pool.js    byte-budgeted pool   public/js/tile-render.js dual SFW/NSFW layers + fallback pyramid
public/js/tile-mutations.js live stroke/remove/restore/flags mutations
public/js/stroke-store.js compact ref-counted typed-array stroke store
public/js/depth-echoes.js decides per stroke (never per tile) which large strokes sink under finer art
public/js/depth-glints.js glints on buried and very small drawings + HUD jump pill
public/js/macro-shift.js  OKLCH color shift of a large stroke that covers finer art, one color per stroke
public/js/nsfw-filter.js  cluster orchestration: words first (so only the word is hidden), then shapes per artist
public/js/hidden-notice.js tells an artist their drawing is hidden: Show Me, Ask for Review, the answer
public/shared/spaces.js   the geometry of a space: its size, what it touches, and the way in and out without a jump
public/shared/backgrounds.js  the paper of a space: one color, a gradient or a circle of colors
public/js/spaces.js       spaces on screen: where they lie, what is seen of them from outside, what a person may do in the one they are in
public/js/own-pinch.js    keeps Safari from taking a pinch for the page or its tabs
public/js/space-travel.js going in and out   space-crumb.js the way back, top left   space-paper.js paints the paper
public/js/space-pictures.js   the pictures on a space from outside, made like those of All Shapes   space-body.js the turned body they are on   space-spin.js turning one by dragging it
public/js/own-marks.js    asks which marks under the eraser belong to this account
public/js/space-place.js  placing and moving: the frame, what is in its way, Next Free Spot   space-panel.js "My Spaces"   space-shapes.js its shapes and the way to the next one
public/js/report-mode.js  "Report a Drawing" from the menu: tap a mark, its drawing is framed, reason, send (loaded on first use)
public/js/staff-news.js   the number of reports in the menu and the switch for notifications, for signed-in staff
public/js/nsfw-shapes.js  anatomical/symbol detectors + stroke features
public/js/nsfw-phallic.js phallic shape detector + rocket/balloon/eyes guards
public/js/nsfw-blobs.js   drawings that are filled: hatched rings, soft discs, pointed shapes, without trusting single lines
public/js/nsfw-gore.js    splattered blood
public/js/nsfw-lines.js   which strokes may be a line of writing (no frames, dashes or underlines)
public/js/nsfw-read.js    reads words stroke after stroke: tilted, spread out, drawn out, starred
public/js/nsfw-letters.js one handwritten letter from examples (line directions on a 5x5 grid)
public/js/nsfw-lexicon.js hidden words (the owner's rules), which of them count inside longer ones
public/js/nsfw-everyday.js harmless words that look like a hidden one and are weighed against it
public/js/nsfw-prepare.js other ways to look at a line: turned, bent, stacked, mirrored, in pieces, with marks between, two rows
public/js/input.js        pointer/touch/keys (pointercancel discard + auto-fit < 8 KB)
public/js/eraser.js       visitor self-eraser (refunds ink) + hit testing
public/js/eyedropper.js   HiDPI canvas color sampler (key I)
public/js/brush-cursor.js brush-footprint hover ring cursor
public/js/color-picker.js inline HSV color picker + swatches + recent colors
public/js/toolbar.js      drawing tools in groups: brush look, correcting, and undo with the ink level
public/js/coords-hud.js   3D HUD, warp popover, share link
public/js/time-bar.js     Gallery 4th-dimension scrollable Time Scrubber
public/js/stroke-outbox.js sends strokes in order, retries, and can take back unsent ones
public/js/live-journal.js recent live changes, replayed onto tiles that were still loading
public/js/net.js          API + SSE            public/js/notices.js  closing/complete/new notices
public/js/main.js         live canvas wiring   public/js/gallery.js  gallery previews
public/js/view.js         past canvas wiring (with Time Scrubber & Safe Mode)
public/shared/codec.js    stroke encode/decode + ink cost (browser AND server use this one file)
public/shared/space-math.js   where a 3D stroke sits: its view, plane and depths (browser AND server)
public/shared/background.js   DONE and tested. Do not change its look or its tests.
public/shared/brushes/    index.js (list + metadata), one file per brush family
admin/                    outside public/: master-init.html, mod-invite.html, index.html, mod.html, canvas.html, admin.js, mod.js,
                          moderate.js, mod-hit.js, flagged-panel.js, review-cards.js, review-list.js (lists and answers, no DOM),
                          inspect-bar.js (bar over the canvas for the drawing under review), stats-panel.js, posts-panel.js, spaces-panel.js,
                          canvas-files.js (export and import), admin.css
test/*.test.js            test/helpers/handwriting.js writes words in many hands and tricks
scripts/backup.js         WAL-safe SQLite backup script
scripts/forget-master-name.js  opens /master/init again when the owner forgot their username
scripts/e2e.mjs           end-to-end check in a real browser on a copy of the data (needs playwright-core and Chrome)
Dockerfile                adapted from the Gallery project; keep its COPY lines matching the folders above
```

## 2. Hidden color field (the secret of the page)

- `backgroundAt(x, y, zoom)` gives the color of a world point at the current zoom. Per frame, sample it
  on a coarse grid (one sample per ~48 screen px), write it to a small offscreen canvas and draw that scaled up
  with smoothing on. Strokes go on top. Redraw only when the camera moves.
- Every bare load of `/` and of a gallery canvas starts at world (0,0), zoom 1 (3D coordinates 0, 0, 0). Never persist
  the camera or rewrite the URL while panning/zooming; only open a shared `?x=...&y=...&z=...` coordinate link directly
  at that exact spot (where `z = log2(zoom)`).
- Never hint at the effect: nothing in UI text, page title, meta tags, tooltips, the gallery or the API.
  Before a page draws, its CSS background is #fff. No theme-color meta tag.
- Toolbar and notices sample the background beneath them and switch between dark and light text,
  with a 300 ms fade, so they stay readable on black.

## 3. World, camera, strokes

- World coords are float64, limited to ±2^30 units, which nobody will reach by hand. Zoom 2^-12 to 2^12.
  All drawing math is camera-relative (subtract the camera first) so large coords do not jitter.
- Drawing is allowed at zoom 2^-11 to 2^12 (symmetrical ±12 zoom range; unrestricted all the way
  zoomed in, leaving the final 1.0 of zoom-out [-12..-11] view-only with "Zoom in to draw").
- Stroke: `{id, seq, brush, color "#rrggbb", opacity 0.05-1, width (world units), seed uint32,
  ox, oy, q, pts}`. `q` = 1/(8*zoom) at drawing time; `pts` = zigzag-varint deltas of (x, y, pressure 0-255) in units
  of `q` from (ox, oy). On the wire `pts` is base64; in SQLite it is a BLOB. Simplify the path before sending
  (tolerance 0.3 screen px).
- The server decodes and recomputes bbox, length, width, bytes and ink cost itself. It never trusts client numbers.
  Reject NaN/Infinity, unknown brush, bad varints, trailing bytes, out-of-range coords or `q`.

### Tables
```
canvases(id INTEGER PK, title, state 'open'|'closed', started_at, closes_at NULL, closed_at NULL,
         close_reason NULL 'full'|'scheduled'|'master', max_bytes, bytes, stroke_count, rev,
         parent_id NULL REFERENCES canvases(id), face NULL, total_bytes, total_strokes)
people(id INTEGER PK, name UNIQUE)   -- long visitor keys once; session_id, ip_key, painter_key hold the id
strokes(id INTEGER PK, canvas_id, session_id, ip_key, brush, color, opacity, width, seed, ox, oy, q, pts BLOB,
        extent REAL, bytes, ink REAL, created_at, removed_at NULL, removed_by NULL 'self'|'master',
        flag NULL 'nsfw'|'hate', flag_reason NULL, flag_score NULL, flag_override NULL 'safe'|'nsfw',
        painter_key NULL, user_id NULL REFERENCES users(id), author_name NULL)
strokes_rt  -- R*Tree(id, minx, maxx, miny, maxy, +canvas_id), padded by brush reach
mark_blocks(id PK, canvas_id, first_id, last_id, n, bytes, box, min_q, max_q, min_at, max_at, people, sums JSON,
            gone BLOB, data BLOB)   -- up to 512 old marks each
budgets(key PK, ink_left, ink_at, day, day_strokes, day_bytes)
moderators(id INTEGER PK, username UNIQUE, password_hash, created_at, revoked_at NULL)
mod_invites(id INTEGER PK, token_hash UNIQUE, label, created_at, expires_at, used_at NULL, used_by NULL)
posts(id INTEGER PK, kind 'announcement'|'patch', version NULL, title, body, show_on_visit, published_at, archived_at NULL)
users(id INTEGER PK, username UNIQUE, display_name, password_hash, credit_by_default, created_at)
user_bookmarks(id INTEGER PK, user_id REFERENCES users(id), label, canvas_id NULL, url, created_at)
strokes_space(id PK, view JSON, cx, cy, cz, radius, ax, ay) + strokes_space_rt (3D R*Tree): place of a 3D brush stroke; ax, ay = the X, Y it belongs to
canvases.space_id: a space has a canvas of its own (its home, parent_id NULL) with sheets like the big one
spaces(id PK, main_id, home_id, owner_id NULL on an import, ip_key, solid, outer_id NULL when it lies nowhere, lies_on, face, x, y, z,
       is_public, bg JSON, guest_bytes, created_at, removed_at, removed_by_mod)
space_members(space_id, user_id)
ink_by_person(sheet_id, user_id, ink)     ink of the marks that are there, by account (0: without one, only in spaces)
space_unlocks(main_id, user_id, solid, price, created_at)   ink_hours(hour, person)   users.seen_at
flag_reviews(id INTEGER PK, root_id, canvas_id, painter_key, stroke_ids, state 'pending'|'approved'|'denied'|'gone',
             created_at, decided_at NULL, decided_by NULL, seen_at NULL)
drawing_reports(id INTEGER PK, root_id, canvas_id, state 'pending'|'dismissed'|'hidden'|'gone', created_at,
                decided_at NULL, decided_by NULL)
drawing_report_marks(stroke_id, report_id, PK both)
drawing_report_people(report_id, person, reason, note, created_at, PK report_id + person)
                -- person = keyed hash that matches nothing else; deleted as soon as the report is answered
app_meta(key PK, value)
```
`seq` is the stroke id. At most ONE canvas is open, enforced by a partial unique index. WAL mode.
**Old marks are packed.** Ten minutes after nobody can undo it, a plain mark moves from `strokes` into a block (`src/sealer.js`):
about 57 bytes instead of 340. Hidden, removed, reported, 3D and Z-Axis marks always stay rows. So never read `strokes` directly:
ask `dbCtx.marks` (`byIds`, `inBox`, `each`, `chunk`, `packed`) or a statement of `src/mark-queries.js`. Whoever changes a mark
calls `takeOut(ids)` in the same transaction first; it is an ordinary row again, with its old id. `public/shared/lean.js` gives a mark
round numbers but keeps its exact shape, as people zoom far into old lines; pages already send marks like that, so packing changes nothing.
`npm run test:packed` runs the tests with everything packed at once.

`canvases.bytes` and `total_bytes` count what marks really take up: they shrink when marks are packed.

Storing a stroke = budget check + insert + byte count + possible close, all in one transaction, followed by
local-neighborhood server-side safety evaluation (`src/safety.js`) that persists `flag`/`flag_reason`/`flag_score`
and broadcasts any retroactive flag changes over SSE (`flags` event).

### Tiles, level of detail, and authoritative Safe Mode
`GET /api/canvases/:sheetId/space?x&y&z&dist` gives the 3D brush strokes around a point (at most 1,500).
`GET /api/canvases/:id/tiles/:z/:x/:y` (z integer -12..12; tile = 512 screen px, 512/2^z world units).
Returns non-removed strokes whose padded bbox meets the tile and whose `extent * 2^z >= 0.5` px, biggest 3000
first, then sorted by id, each carrying its timestamp `t`, optional `cover` metadata, and server-authoritative
safety flag `f` (`1` = nsfw, `2` = hate, omitted when safe or moderator-overridden), plus buried-drawing `echoes`
(tagged `nsfwOnly` when every underlying stroke is flagged) and a `complete` boolean when no hidden finer strokes exist.
The server accelerates busy 150k+ stroke canvases with an extent-tiered 2D spatial hash grid (`src/spatial-grid.js`).
The client deduplicates strokes in a ref-counted compact store, chunks large tile ingestion (>240 strokes), pools
HiDPI offscreen tile bitmaps under a strict byte budget (zero bitmaps for empty tiles), synthesizes `complete` child
tiles with zero fetches, prefetches along zoom/pan velocity, time-slices progressive rasterization (`tile-draw.js`),
maintains separate SFW and merged SFW+NSFW layers (lazy-rasterizing the active layer), and uses a deep multi-level
fallback pyramid with synchronized two-phase zoom crossfades. Safe Mode (ON by default, toggleable by visitors,
auto-disabled on moderation views) simply reads `s.f` so flagged strokes are omitted completely at every zoom from
-12 to +12, in gallery previews, during 4D time-bar playback, and in hidden-drawing glints/counts.
Hidden: rude words and slurs, "shit", drug names, explicit shapes, hate symbols, splattered blood. Fine by the owner's
decision: poop, weapons, BS, WTF, damn, crap, hell. A word over a drawing hides only the word (read per artist in the
order of drawing).
Artists in Safe Mode are told when their own drawing is hidden and may ask for a review; any moderator can answer
(Show Again / Keep Hidden). Moderators can hide a drawing themselves (Mark NSFW); rescans never undo a moderator's choice.
Anybody, signed in or not, can report a drawing. The server finds the whole drawing of the tapped mark itself. A report
hides nothing, says nothing about the artist, and joins an open report that shares a mark with it (one report, a count of
people). Moderators answer Hide (same path as Mark NSFW) or Dismiss. Marks judged that way do not come back; the drawing
can be reported again once it holds a mark no moderator has judged. If a report grew while a moderator looked at it, the
answer is refused (409, reason `grown`) until they have seen the new marks. The report of a deleted drawing waits
an hour, in case a moderator brings the drawing back; then it closes itself.
Moderation lists change card by card and never reload from scratch, so the page keeps its place. "Inspect" links carry
`&review=ID`, `&report=ID` or `&flag=<first stroke id>`; the canvas page opens the inspect bar for it.
Strokes under 1.5 px wide on screen are drawn as plain lines.
Closed canvases: tiles get a versioned ETag (`W/"c<id>-v2-r<rev>-..."`) including canvas `rev` (bumped on every
removal, restore, or flag change), so moderation and format upgrades take effect immediately.

## 4. Limits (all in src/config.js)

| Limit | Value |
|---|---|
| Canvas size | 50 MB of live stroke data (`CANVAS_MAX_MB`), about a million packed marks |
| Sheets in the server's memory | 400 MB; the ones unused for longest go first |
| One stroke | 2,000 points, 8 KB, screen width 0.05-400 px at draw zoom, 60 s |
| Ink tank (session) | 1,500,000 px², refills fully over 60 min |
| Ink cost | screen-space length x width at draw zoom + 200 (scale-invariant across zoom) |
| Session per day | 600 strokes, 300 KB (0.6% of a canvas) |
| Public ink by people | 15,000,000 an hour divided by the networks that drew per hour in the last 7 days (hours without anybody left out), 300,000 to 3,000,000 each; the tank and the limits per day move along. Before 24 such hours: the values above |
| Spaces | 700 MB a canvas; one person 2 MB for sure plus an even share of half the rest, 50 MB at most; the unused part of the 2 MB is lent out after 90 days without a visit |
| Shapes for spaces | Flat is free, then one after the other: 500,000 ink x faces x (1 + empty faces / all faces of one's spaces); own spaces count twice, a face counts as used from 20,000 ink |
| IP per day | 3x the session limits, own ink tank also 3x (stops clearing cookies) |
| Rate | 4 strokes/s, burst 10; request body 16 KB (public), 512 KB (signed-in moderation writes) |
| Reports | 20 per visitor, 60 per IP, refilling over an hour; 40 waiting per visitor; note 200 characters |
| Reports nobody needed (`src/report-trust.js`) | after 5 dismissed ones (15 per IP), if there are more than 4 of them for each right one: 2 a day (6 per IP) reach the list, without a notification; the others get the same thanks and are dropped. Answers fade by half in 30 days. One visitor sets off at most 3 notifications an hour |
| SSE | 10 connections per IP, 2,000 total |

A full tank paints roughly three quarters of one 1080p screen at zoom 1, so nobody can cover the canvas.
The toolbar shows a small ink level; when empty: "Out of ink. More in 4 min." Session = random id in an HttpOnly signed cookie.
IP key = HMAC of normalized IP with a server secret (IPv6 grouped by `/64`, IPv4-mapped `::ffff:` mapped to canonical IPv4);
raw IPs are never stored. Use the socket address unless `TRUST_PROXY=1`, then the LAST X-Forwarded-For entry.
The master is exempt from session/IP limits, not from the canvas size.
Undo & Eraser: visitors can undo or sweep-erase their own strokes from the last 10 minutes while the canvas is open,
returning both canvas bytes and spent ink. With an account the eraser takes every mark drawn with it, however old (no ink back after 10 minutes). Long fast strokes are automatically simplified to stay within the 8 KB limit.

## 5. Canvas lifecycle

- Only the master starts a canvas, including the very first. With none yet, `/` is blank white with "No canvas yet."
- Closing soon: `bytes >= 90%` of max, or `closes_at` within 24 h. Everyone gets a notice over SSE and in
  `/api/state`: "This canvas is almost full: 8% left." or "This canvas closes in 3 h 10 min." (live countdown).
  It can be dismissed, and comes back at 97% full and at 1 h, 10 min and 1 min.
- Closes when full, on schedule, or when the master says so. Scheduled closes also happen on start-up if missed.
  Strokes begun before a scheduled close are accepted for 5 s after it. A stroke that would pass max_bytes is
  refused and closes the canvas.
- Closed: `/` keeps showing it, "This canvas is complete.", tools hidden, look around freely. It never reopens,
  even if removals free space.
- Starting a new canvas closes the current one first (after a confirm in the UI). Open pages show
  "A new canvas has started." with a button; never yank people away.
- Gallery `/gallery`: all closed canvases, newest first: title, dates, number of marks, and a live-rendered preview of
  the home view (respecting Safe Mode). Opens `/gallery/:id`, view only, with a 4th-dimension scrollable Time Scrubber
  (`time-bar.js`) that plays back or scrubs the canvas across its `timeRange`.

## 6. Master, Moderators, and Optional User Accounts

- One sign-in page, `/login`, for artists, moderators and the owner; `/master/login`, `/mod/login` and `/admin/login` lead
  there. Behind the card runs an infinity track of ASCII characters that turns from blue to purple along the loop.
- Names are compared only after `plainName` (`src/names.js`) accepted them: 3 to 32 ASCII letters, digits, `_`, `-`. Anything else, such as
  an emoji, gets the same "wrong name or password" and never reaches an account.
- The owner's username is chosen once at `/master/init` with the Master Password; the page is gone after that. Until then it is
  `master`. `scripts/forget-master-name.js` opens the page again. A wrong owner name costs the same time and tries as any other name.
- Master:
  `MASTER_PASSWORD` from env; if empty, every `/master`, `/mod`, and `/admin` route is 404. Compare SHA-256 digests with
  `timingSafeEqual`. 5 wrong tries per normalized IP (`/64` for IPv6) per 15 min in an isolated `master` lockout bucket,
  then 429. Refuse to start with `devpass` when `NODE_ENV=production`.
- Moderators (`/mod/invite/:token`, one-time expiring invite signup):
  Master creates one-time invites (stored as SHA-256 token hash, redeemed atomically in one transaction). Passwords are
  hashed with salted `scrypt`. Lockout buckets are strictly isolated per portal (`master` / `mod` / `invite` / `user`) so
  moderator sign-in never clears Master failures. Revoking a moderator immediately destroys all their active sessions.
  Moderators can open any canvas (including 3D faces) to erase/remove/restore strokes, view anonymous drawing stats
  (`stats-panel.js`), and review the Flagged & Hate Symbols panel (with Mark Safe), but CANNOT start, close, edit/schedule
  canvases, publish Master posts, manage moderators, or create invites.
- Optional User Accounts (`/login`, `/signup`, top-right Account HUD):
  Visitors can draw completely anonymously without signing in, or create an optional account (salted `scrypt` password) to
  save 2D/3D coordinate Bookmarks and opt in/out of leaving their display name on artworks (defaulting to off/toggleable per
  stroke; anonymous drawings never expose account names in Gallery Contributors).
- Fresh-visit 18+ prompt, Master announcements, What's New & PWA:
  The 18+ question is asked only when a visitor turns Safe Mode off (under-18 keeps it on). First visits
  display unseen Master fresh-visit announcements (`posts`). `/whats-new` presents user-facing patch notes with per-person
  unread tracking. `manifest.webmanifest`, `sw.js`, and 192/512 PNG icons make the app installable as a web app (PWA).
- Cookies (`master`, `mod`, `ic_user`, `sid`, `pid`): HttpOnly, SameSite=Strict/Lax, Path=/, Secure on https. Sign-ins
  (`src/sign-ins.js`) are random 32-byte tokens, hashed in the `sign_ins` table, so a restart signs nobody out. They end
  30 days after the last visit, on sign-out, when a moderator is revoked, and the master's when MASTER_PASSWORD changes. Every write needs an `Origin` equal to `Host`.
- Notifications about reports: `POST /api/notify` (staff only) keeps a device in `push_devices`, tied to its sign-in and gone
  with it. A new report sends at most one a minute, sealed, with the number and the link and nothing about the drawing or
  the reporter. The key pair is `data/push.key`; a new one ends all subscriptions.
- No public page, script, robots.txt, sitemap or API answer may mention `/admin`, `/master`, or `/mod`. All portal
  answers: `X-Robots-Tag: noindex`, `Cache-Control: no-store`. Logged-out visits (other than login and invite pages)
  are 404, not a redirect. Portal JS is served only to signed-in Master/Moderators.
- `/master` (`/admin`): fill level, marks today, start new canvas (title), schedule/clear closing time, close now,
  anonymous drawing stats (Ink Over Time + live unique painters), Master Posts & Patch Notes composer, list of canvases,
  moderator & invite management, Flagged & Hate Symbols panel (thumbnails, 3D face badges, `?s=&f=` coordinate jump links,
  Mark Safe sticky override, Master instant Delete), logout.
- Turning 3D Solids (see `BLUEPRINT-3D.md`): every canvas can switch between Flat, Cube (6), Octahedron (8), Dodecahedron (12),
  and Icosahedron (20) faces sharing the root canvas's 50 MB limit, lifecycle, Time Bar, Safe Mode, and Contributors view.

## 7. API

```
GET  /api/state                          {canvas|null (with sheets[]), me:{ink,inkMax,refillPerSec,strokesLeft,bytesLeft}}
GET  /api/canvases                       closed canvases
GET  /api/canvases/:id                   one canvas (with timeRange: {min, max} & sheets[])
GET  /api/canvases/:id/contributors      grouped drawings & anonymous/named contributor credits (respects ?safe=1)
GET  /api/canvases/:id/tiles/:z/:x/:y    {rev, strokes:[...], echoes:[...], complete}
POST /api/canvases/:id/strokes           -> 201 {stroke, me} | 400 | 409 closed | 413 | 429 {reason, retryAfter, me} (supports face?)
GET  /api/canvases/:id/my-hidden         the caller's own hidden drawings and review answers
POST /api/canvases/:id/my-hidden/review {ids} | /my-hidden/seen
GET  /api/strokes/:id/outline            the frame around the whole drawing of one mark {canvasId, solid, face, x, y, z, bbox, view?}
POST /api/reports {strokeId, reason: nudity|hate|gore|harassment|other, note?}   -> 201 {ok} | 400 | 403 | 404 | 429
GET  /api/strokes/own?ids=1,2            {ids}: those of up to 100 marks that were drawn with the account of the asker, never whose the others are
DELETE /api/strokes/:id                  own, recent, or drawn with the same account at any time (Undo and visitor Eraser, works across 3D faces); in a space everything, by its owner and the people they invite
GET  /api/canvases/:id/spaces            {spaces:[{id, home, outer, name, owner, solid, on, face, x, y, z, isPublic, bg, sheets, role?, draw, place}]}
POST /api/canvases/:id/spaces {solid, on, face, x, y, z}   account needed -> 201 | 401 | 409 {reason, check?}; :id may be a space (whitelist or public)
GET  /api/canvases/:id/spaces/check?solid=&on=&face=&x=&y=&z=&move=   is this place free, and what is in the way; or why nothing can be placed in here (too deep, private, full, or without `move` no new space for this person: network, room, one, locked)
GET  /api/canvases/:id/spaces/free?...   {place}: the nearest free one, or null (with `reason` and `error` when nothing can be placed in here)
GET  /api/canvases/:id/my-drawings       {drawings:[{id, canvasId, home, space?, solid, face, view?, x, y, z, bbox, marks, at, picture}], more}: one's own, on the canvas and in its spaces
GET  /api/canvases/:id/my-spaces         {spaces, invited, unlocked, next?: {solid, have, price, least}, used, room, unlimited?}   unlimited: the master, as many spaces as they like and no 429
PATCH /api/spaces/:id {isPublic, bg} | DELETE /api/spaces/:id   its owner only; DELETE can be undone for 10 minutes:
POST /api/spaces/:id/restore | /place {root, on, face, x, y, z} (moves it) | /out (also the owner of the space it lies in)
POST /api/spaces/:id/members {username} | DELETE /api/spaces/:id/members/:username
                                         changes: 1.5/s per browser, then 429; events `spaces` {space} or {gone: id} outside, `space` inside
GET  /api/canvases/:id/dives?solid=      Z-Axis strokes of one shape, joined from their slices
GET  /api/canvases/:sheetId/space?x=&y=&z=&dist=   3D marks near a point; with face=&x=&y=&r= those seen on that face
GET  /api/events?canvas=:id              SSE: stroke, sheet, remove, restore, flags, spaces, space, status, closed, started; 25 s heartbeat
GET  /api/posts                          active Master announcements & What's New patch notes
GET  /api/me                             optional signed-in account profile & bookmarks (or {user:null})
POST /api/auth/signup | login | logout   optional public account auth (scrypt + isolated rate limit)
PATCH /api/me/preferences                update display name & artwork credit opt-in
POST /api/bookmarks | DELETE /api/bookmarks/:id   save / delete 2D or 3D spot bookmarks
GET  /master/init | POST /master/init    {password, username} works once
POST /master/login | /master/logout      (legacy /admin/login | /admin/logout supported)
POST /master/api/canvases                {title, closesAt?}
PATCH /master/api/canvases/:id           {title?, closesAt?|null}
POST /master/api/canvases/:id/close
GET  /master/api/stats                   (and /mod/api/stats) anonymous Ink Over Time & live unique painters
GET  /master/api/posts | POST /master/api/posts | DELETE /master/api/posts/:id   Master posts & patch notes
GET  /master/api/moderators              list moderators & active invites
POST /master/api/moderators/invite       create one-time moderator invite link
DELETE /master/api/moderators/invite/:hash | POST /master/api/moderators/:id/revoke
POST /mod/login | /mod/logout | /mod/invite/:token
GET  /master/api/canvases/:id/flagged    (and /mod/api/canvases/:id/flagged) saved server flags & previews (with face & linkQuery)
GET  /master/api/canvases/:id/export     (one canvas as a gzipped file, nothing about its visitors)
POST /master/api/canvases/import         (such a file becomes a closed canvas of its own)
POST /master/api/strokes/remove | restore | mark-safe | mark-nsfw  (and /mod/api/strokes/*, /admin/api/strokes/*)
```
GET  /master/api/strokes/:id/drawing     every mark of the same drawing by the same artist (and /mod/...)
GET  /master/api/canvases/:id/spaces | POST /master/api/spaces/:id/out | DELETE /master/api/spaces/:id   list, take off, delete for good (and /mod/...)
GET  /master/api/canvases/:id/reviews | POST /master/api/reviews/:id {decision:'approve'|'deny'}  (and /mod/...)
GET  /master/api/canvases/:id/reports | POST /master/api/reports/:id {decision:'hide'|'dismiss', marks?}  (and /mod/...)
Public answers never include session_id or ip_key. JSON POSTs need `Content-Type: application/json`. Headers: CSP `default-src 'self'` (no inline
script), nosniff, `frame-ancestors 'none'`. Static serving must be safe against path traversal.

## 8. Brushes (22)

Each brush: `{id, name, family, minWidth, maxWidth, reach (bbox padding as a multiple of width), draw(ctx, pts, style, rng)}`.
Deterministic from `seed`, so everybody sees the same mark at every zoom. Source-over blending only.
- Line: pen, fineliner, marker, highlighter, dashed, dotted
- Pressure/speed: ink brush, calligraphy (angled nib), quill, ribbon
- Dry: pencil, crayon, chalk, charcoal, dry bristle
- Wet: watercolor, wet ink (bleeds), splatter
- Air/effects: spray, neon, stipple, stars
Picker shows a real rendered sample stroke per brush, grouped by family. Also: size, opacity, color (24 swatches + custom), recent colors.
Default: pen, near-black, 6 px. Without a pen device, pressure comes from speed.

## 9. Look and controls

Futuristic hyperspace glass HUD over the live canvas (pure white home canvas stays untouched; chrome adapts smoothly on dark backgrounds), with full dark hyperspace styling on Gallery, Sign-in, and Admin Mission Control. Bottom-center toolbar with the drawing tools only, a separate bar for getting around (`nav-bar.js`), top-left 3D `(X, Y, Z)` coordinate readout with one-click share link and coordinate warp popover, one menu in the top right corner (other pages, Safe Mode, account).
Mouse: drag draws, wheel zooms at the cursor, space/middle/right drag pans. Touch: one finger draws, two fingers pan and pinch
(a second finger cancels the started stroke). Trackpad: scroll pans, pinch (ctrl+wheel) zooms; pick by wheel delta style.
Keys: B brushes, E eraser, I eyedropper, L size-lock, [ ] size, Ctrl+Z undo, H hand, 0 home, +/- zoom. Works at 360 px wide; 44 px touch targets; aria-labels; respects reduced motion.
A stroke shows at once and is swapped for the server copy; if refused, it fades out and says why. `pointercancel` cleanly discards an interrupted stroke or erase sweep.

## 10. Milestones: one commit each, tests green before each commit

1. **v0.2.0** config, db, codec, canvases, strokes, budget + unit tests
2. **v0.3.0** auth, routes, SSE + HTTP tests on a random port and temp dataDir
3. **v0.4.0** camera, renderer, input, net, line brushes: draw and see it live in two tabs
4. **v0.5.0** all 22 brushes, picker, ink level, undo
5. **v0.6.0** notices, complete state, gallery
6. **v0.7.0** admin dashboard and moderation
7. **v0.8.0** README (run, Docker with `-e MASTER_PASSWORD` and a `/data` volume, env, reverse proxy, backup of `data/`), polish on phone widths, full test pass

Must-have tests: codec round trip and hostile input; ink refill; session, IP and burst limits; cookie clearing does not reset the IP limit; concurrent posts
at the size limit never pass max_bytes; close when full / scheduled / missed while down; no draw or undo after close; only one open canvas;
master can remove and restore on open AND closed canvases and viewers get the event; every admin route refuses without a cookie or with a foreign Origin;
login lockout; no "admin" string in anything under public/ or in public API answers; session_id/ip_key never leak; path traversal; tile level of detail;
every brush draws without throwing against a stub ctx and is deterministic per seed.
