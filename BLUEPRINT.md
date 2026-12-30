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
src/db.js                 schema, prepared statements, migrations (canvases, strokes, moderators, invites, safety)
src/canvases.js           lifecycle: start, schedule, close, fill, status, timeRange
src/strokes.js            validate, store, tile query, remove, restore
src/echoes.js             server-side buried-drawing echo extraction
src/spatial-index.js      per-canvas TypedArray spatial index, payload LRU, macro cover metadata
src/spatial-grid.js       extent-tiered 2D spatial hash accelerator for 150k+ stroke canvases
src/safety.js             authoritative server-side Safe Mode & Hate Symbol classifier + Mark Safe overrides
src/flagged.js            saved server-flag review feed for Master & Moderator portals
src/budget.js             session + IP limits (IPv6 /64 + IPv4-mapped normalized)
src/auth.js               master & moderator login (scrypt), one-time invites, cookies, IPv6 lockout, origin check
src/events.js             SSE hub (stroke, remove, restore, flags, status, closed, started)
src/routes.js             public routing, static files, dispatch to master & moderator routes
src/admin-routes.js       master /master* & legacy /admin* routes, moderator/invite management
src/mod-routes.js         moderator /mod* routes, invite redemption, flagged feed, stroke remove/restore/mark-safe
src/http-utils.js         security headers, gzip, body parsing (16 KB public / 512 KB moderation), safe static serving
public/index.html         live canvas          public/gallery.html   list of past canvases
public/view.html          one past canvas      (read-only viewer + 4D Time Scrubber)
public/logo.svg           brand lockup         public/favicon.svg    neutral tab icon
public/js/camera.js       pan/zoom & 3D coords public/js/renderer.js stage + background + glints
public/js/bg-smooth.js    WebGL/CPU C2 B-spline + IGN background de-banding (leaves background.js untouched)
public/js/tiles.js        tile streaming LRU   public/js/tile-draw.js progressive rasterizer + compositor
public/js/tile-pool.js    byte-budgeted pool   public/js/tile-render.js dual SFW/NSFW layers + fallback pyramid
public/js/tile-mutations.js live stroke/remove/restore/flags mutations
public/js/stroke-store.js compact ref-counted typed-array stroke store
public/js/depth-echoes.js multi-tier depth excavation (up to 8 stacked macro layers)
public/js/depth-glints.js breathing depth glints + HUD jump pill
public/js/macro-shift.js  world-continuous OKLCH gradient shift on covering macro strokes
public/js/nsfw-filter.js  Safe Mode toggle + cluster orchestration
public/js/nsfw-shapes.js  anatomical/symbol detectors + stroke features
public/js/nsfw-phallic.js phallic shape detector + rocket/balloon/eyes guards
public/js/nsfw-text.js    whole-word profanity & hate-slur matcher (dashed/dotted aware)
public/js/nsfw-glyphs.js  7x7 A-Z + handwritten lowercase glyph templates & discriminators
public/js/input.js        pointer/touch/keys (pointercancel discard + auto-fit < 8 KB)
public/js/eraser.js       visitor self-eraser (refunds ink) + hit testing
public/js/eyedropper.js   HiDPI canvas color sampler (key I)
public/js/brush-cursor.js brush-footprint hover ring cursor
public/js/color-picker.js inline HSV color picker + swatches + recent colors
public/js/toolbar.js      brush UI, eraser, eyedropper, ink meter, hand toggle
public/js/coords-hud.js   3D HUD, warp popover, share link
public/js/time-bar.js     Gallery 4th-dimension scrollable Time Scrubber
public/js/net.js          API + SSE            public/js/notices.js  closing/complete/new notices
public/js/main.js         live canvas wiring   public/js/gallery.js  gallery previews
public/js/view.js         past canvas wiring (with Time Scrubber & Safe Mode)
public/shared/codec.js    stroke encode/decode + ink cost (browser AND server use this one file)
public/shared/background.js   DONE and tested. Do not change its look or its tests.
public/shared/brushes/    index.js (list + metadata), one file per brush family
admin/                    outside public/: master-login.html (purple Matrix), mod-login.html & mod-invite.html (blue Matrix),
                          matrix.js, login.html (legacy script-free form), index.html, mod.html, canvas.html,
                          admin.js, mod.js, moderate.js, mod-hit.js, flagged-panel.js, admin.css
test/*.test.js
scripts/backup.js         WAL-safe SQLite backup script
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
         close_reason NULL 'full'|'scheduled'|'master', max_bytes, bytes, stroke_count)
strokes(id INTEGER PK, canvas_id, session_id, ip_key, brush, color, opacity, width, seed, ox, oy, q, pts BLOB,
        extent REAL, bytes, ink REAL, created_at, removed_at NULL, removed_by NULL 'self'|'master',
        flag NULL 'nsfw'|'hate', flag_reason NULL, flag_score NULL, flag_override NULL 'safe')
strokes_rt  -- R*Tree(id, minx, maxx, miny, maxy, +canvas_id), padded by brush reach
budgets(key PK, ink_left, ink_at, day, day_strokes, day_bytes)
moderators(id INTEGER PK, username UNIQUE, password_hash, created_at, revoked_at NULL)
mod_invites(id INTEGER PK, token_hash UNIQUE, note, created_at, expires_at, used_at NULL, used_by NULL, revoked_at NULL)
app_meta(key PK, value)
```
`seq` is the stroke id. At most ONE canvas is open, enforced by a partial unique index. WAL mode.
Storing a stroke = budget check + insert + byte count + possible close, all in one transaction, followed by
local-neighborhood server-side safety evaluation (`src/safety.js`) that persists `flag`/`flag_reason`/`flag_score`
and broadcasts any retroactive flag changes over SSE (`flags` event).

### Tiles, level of detail, and authoritative Safe Mode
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
Strokes under 1.5 px wide on screen are drawn as plain lines.
Closed canvases: tiles get a versioned ETag (`W/"c<id>-v2-r<rev>-..."`) including canvas `rev` (bumped on every
removal, restore, or flag change), so moderation and format upgrades take effect immediately.

## 4. Limits (all in src/config.js)

| Limit | Value |
|---|---|
| Canvas size | 50 MB of live stroke data (`CANVAS_MAX_MB`), about 150k+ strokes |
| One stroke | 2,000 points, 8 KB, screen width 0.05-400 px at draw zoom, 60 s |
| Ink tank (session) | 1,500,000 px², refills fully over 60 min |
| Ink cost | screen-space length x width at draw zoom + 200 (scale-invariant across zoom) |
| Session per day | 600 strokes, 300 KB (0.6% of a canvas) |
| IP per day | 3x the session limits, own ink tank also 3x (stops clearing cookies) |
| Rate | 4 strokes/s, burst 10; request body 16 KB (public), 512 KB (signed-in moderation writes) |
| SSE | 10 connections per IP, 2,000 total |

A full tank paints roughly three quarters of one 1080p screen at zoom 1, so nobody can cover the canvas.
The toolbar shows a small ink level; when empty: "Out of ink. More in 4 min." Session = random id in an HttpOnly signed cookie.
IP key = HMAC of normalized IP with a server secret (IPv6 grouped by `/64`, IPv4-mapped `::ffff:` mapped to canonical IPv4);
raw IPs are never stored. Use the socket address unless `TRUST_PROXY=1`, then the LAST X-Forwarded-For entry.
The master is exempt from session/IP limits, not from the canvas size.
Undo & Eraser: visitors can undo or sweep-erase their own strokes from the last 10 minutes while the canvas is open,
returning both canvas bytes and spent ink. Long fast strokes are automatically simplified to stay within the 8 KB limit.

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

## 6. Master and Moderators

- `/master/login` (purple neon Matrix over wall of black `0`s; legacy `/admin/login` kept script-free for compatibility):
  `MASTER_PASSWORD` from env; if empty, every `/master`, `/mod`, and `/admin` route is 404. Compare SHA-256 digests with
  `timingSafeEqual`. 5 wrong tries per normalized IP (`/64` for IPv6) per 15 min, then 429. Refuse to start with
  `devpass` when `NODE_ENV=production`. Matrix backgrounds respect `prefers-reduced-motion`.
- Moderators (`/mod/login`, blue neon Matrix; `/mod/invite/:token`, one-time expiring invite signup):
  Master creates one-time invites (stored as SHA-256 token hash, redeemed atomically in one transaction). Passwords are
  hashed with salted `scrypt`. Revoking a moderator immediately destroys all their active sessions. Moderators can open
  any canvas to erase/remove/restore strokes and review the Flagged & Hate Symbols panel (with Mark Safe), but CANNOT
  start, close, edit/schedule canvases, manage moderators, or create invites.
- Cookies (`master`, `mod`): random 32-byte tokens, stored hashed in memory, 12 h, HttpOnly, SameSite=Strict, Path=/,
  Secure on https. Logout deletes them. Every write needs an `Origin` equal to `Host`.
- No public page, script, robots.txt, sitemap or API answer may mention `/admin`, `/master`, or `/mod`. All portal
  answers: `X-Robots-Tag: noindex`, `Cache-Control: no-store`. Logged-out visits (other than login and invite pages)
  are 404, not a redirect. Portal JS is served only to signed-in Master/Moderators.
- `/master` (`/admin`): fill level, marks today, start new canvas (title), schedule/clear closing time, close now,
  list of canvases, moderator & invite management, Flagged & Hate Symbols panel (thumbnails, coordinate jump links,
  Mark Safe sticky override, Master instant Delete), logout.
- Removing drawings: `/master/canvas/:id` (`/admin/canvas/:id`, `/mod/canvas/:id`) is the viewer plus `moderate.js`
  (with Safe Mode auto-disabled). Tap/click a mark, sweep-erase any marks, or drag a box to select several; supports
  "Remove", "Remove everything by this visitor" (shows count, asks first), and Undo restore (up to 512 KB / 3,000+ IDs).
  Removal is soft (`removed_at`), disappears live for all viewers, and frees bytes.

## 7. API

```
GET  /api/state                          {canvas|null, me:{ink,inkMax,refillPerSec,strokesLeft,bytesLeft}}
GET  /api/canvases                       closed canvases
GET  /api/canvases/:id                   one canvas (with timeRange: {min, max})
GET  /api/canvases/:id/tiles/:z/:x/:y    {rev, strokes:[...], echoes:[...], complete}
POST /api/canvases/:id/strokes           -> 201 {stroke, me} | 400 | 409 closed | 413 | 429 {reason, retryAfter, me}
DELETE /api/strokes/:id                  own, recent (used by Undo and visitor Eraser)
GET  /api/events?canvas=:id              SSE: stroke, remove, restore, flags, status, closed, started; 25 s heartbeat
POST /master/login | /master/logout      (legacy /admin/login | /admin/logout supported)
POST /master/api/canvases                {title, closesAt?}
PATCH /master/api/canvases/:id           {title?, closesAt?|null}
POST /master/api/canvases/:id/close
GET  /master/api/moderators              list moderators & active invites
POST /master/api/invites                 create one-time moderator invite link
POST /master/api/invites/:id/revoke | /master/api/moderators/:id/revoke
POST /mod/login | /mod/logout | /mod/invite/:token
GET  /master/api/canvases/:id/flagged    (and /mod/api/canvases/:id/flagged) saved server flags & previews
POST /master/api/strokes/remove | restore | mark-safe  (and /mod/api/strokes/*, /admin/api/strokes/*)
```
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

Futuristic hyperspace glass HUD over the live canvas (pure white home canvas stays untouched; chrome adapts smoothly on dark backgrounds), with full dark hyperspace styling on Gallery, Sign-in, and Admin Mission Control. Slim bottom-center toolbar, top-left 3D `(X, Y, Z)` coordinate readout with one-click share link and coordinate warp popover, top-right Gallery link.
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
