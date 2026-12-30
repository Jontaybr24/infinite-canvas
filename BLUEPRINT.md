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
src/db.js                 schema, prepared statements
src/canvases.js           lifecycle: start, schedule, close, fill, status
src/strokes.js            validate, store, tile query, remove, restore
src/budget.js             session + IP limits
src/auth.js               master login, cookies, origin check
src/events.js             SSE hub
src/routes.js             public routing, static files, dispatch to admin routes
src/admin-routes.js       master /admin* routes and auth gates
src/http-utils.js         security headers, gzip, body parsing, safe static serving
public/index.html         live canvas          public/gallery.html   list of past canvases
public/view.html          one past canvas      (same app modules, read-only)
public/js/camera.js       pan/zoom & 3D coords public/js/renderer.js stage + background
public/js/tiles.js        tile LRU cache       public/js/coords-hud.js 3D HUD, warp, share link
public/js/input.js        pointer/touch/keys   public/js/toolbar.js  brush UI
public/js/net.js          API + SSE            public/js/notices.js  closing/complete/new notices
public/js/main.js         wiring               public/js/gallery.js
public/shared/codec.js    stroke encode/decode + ink cost (browser AND server use this one file)
public/shared/background.js   DONE and tested. Do not change its look or its tests.
public/shared/brushes/    index.js (list + metadata), one file per brush family
admin/login.html, admin/index.html, admin/admin.js, admin/moderate.js   outside public/
test/*.test.js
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
- Drawing is allowed at zoom 2^-11 to 2^11 (symmetrical ±12 zoom range, leaving the final 1.0
  of zoom-out [-12..-11] and zoom-in [11..12] view-only, with "Zoom in to draw" / "Zoom out to draw").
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
        extent REAL, bytes, ink REAL, created_at, removed_at NULL, removed_by NULL 'self'|'master')
strokes_rt  -- R*Tree(id, minx, maxx, miny, maxy, +canvas_id), padded by brush reach
budgets(key PK, ink_left, ink_at, day, day_strokes, day_bytes)
```
`seq` is the stroke id. At most ONE canvas is open, enforced by a partial unique index. WAL mode.
Storing a stroke = budget check + insert + byte count + possible close, all in one transaction.

### Tiles and level of detail
`GET /api/canvases/:id/tiles/:z/:x/:y` (z integer -12..12; tile = 512 screen px, 512/2^z world units).
Returns non-removed strokes whose padded bbox meets the tile and whose `extent * 2^z >= 0.5` px, biggest 3000
first, then sorted by id, plus buried-drawing `echoes` and a `complete` boolean when no hidden finer strokes exist.
The client deduplicates strokes in a ref-counted compact store, pools HiDPI offscreen tile bitmaps under a strict byte
budget (zero bitmaps for empty tiles), synthesizes `complete` child tiles with zero fetches, prefetches along zoom/pan
velocity, time-slices rasterization, and uses a deep multi-level fallback pyramid with smooth crossfades. A new stroke
or a removal redraws only the visible tiles it touches.
Strokes under 1.5 px wide on screen are drawn as plain lines.
Closed canvases: tiles get an ETag that includes a canvas `rev` (bumped on every removal/restore), so moderation shows at once.

## 4. Limits (all in src/config.js)

| Limit | Value |
|---|---|
| Canvas size | 50 MB of live stroke data (`CANVAS_MAX_MB`), about 150k+ strokes |
| One stroke | 2,000 points, 8 KB, screen width 0.05-400 px at draw zoom, 60 s |
| Ink tank (session) | 1,500,000 px², refills fully over 60 min |
| Ink cost | screen-space length x width at draw zoom + 200 (scale-invariant across zoom) |
| Session per day | 600 strokes, 300 KB (0.6% of a canvas) |
| IP per day | 3x the session limits, own ink tank also 3x (stops clearing cookies) |
| Rate | 4 strokes/s, burst 10; request body 16 KB |
| SSE | 10 connections per IP, 2,000 total |

A full tank paints roughly three quarters of one 1080p screen at zoom 1, so nobody can cover the canvas.
The toolbar shows a small ink level; when empty: "Out of ink. More in 4 min." Session = random id in an HttpOnly signed cookie.
IP key = HMAC of IP with a server secret; raw IPs are never stored. Use the socket address unless `TRUST_PROXY=1`, then the
LAST X-Forwarded-For entry. The master is exempt from session/IP limits, not from the canvas size.
Undo: visitors can remove their own strokes from the last 10 minutes while the canvas is open. Undo returns both canvas bytes and spent ink.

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
  the home view. Opens `/gallery/:id`, view only.

## 6. Master

- `/admin/login`: one password field. `MASTER_PASSWORD` from env; if empty, every /admin route is 404. Compare SHA-256
  digests with `timingSafeEqual`. 5 wrong tries per IP per 15 min, then 429. Refuse to start with `devpass` when NODE_ENV=production.
- Cookie `master`: random 32-byte token, stored hashed in memory, 12 h, HttpOnly, SameSite=Strict, Path=/, Secure on https.
  Logout deletes it. Every admin write also needs an Origin equal to the Host.
- No public page, script, robots.txt, sitemap or API answer may mention /admin. All /admin answers: `X-Robots-Tag: noindex`,
  `Cache-Control: no-store`. Logged-out visits to /admin* (other than login) are 404, not a redirect. Admin JS is served only to the master.
- `/admin`: fill level, marks today, start new canvas (title), schedule/clear closing time, close now, list of canvases, logout.
- Removing drawings: `/admin/canvas/:id` is the normal viewer plus `moderate.js`, for the open canvas and all past ones.
  Click a mark: topmost hit is outlined, with "Remove" and "Remove everything by this visitor" (shows the count, asks first).
  Drag a box to select several. Undo restores. Removal is soft (`removed_at`), disappears live for all viewers, frees bytes.

## 7. API

```
GET  /api/state                          {canvas|null, me:{ink,inkMax,refillPerSec,strokesLeft,bytesLeft}}
GET  /api/canvases                       closed canvases
GET  /api/canvases/:id                   one canvas
GET  /api/canvases/:id/tiles/:z/:x/:y    {rev, strokes:[...], echoes:[...], complete}
POST /api/canvases/:id/strokes           -> 201 {stroke, me} | 400 | 409 closed | 413 | 429 {reason, retryAfter, me}
DELETE /api/strokes/:id                  own, recent
GET  /api/events?canvas=:id              SSE: stroke, remove, restore, status, closed, started; 25 s heartbeat
POST /admin/login | /admin/logout
POST /admin/api/canvases                 {title, closesAt?}
PATCH /admin/api/canvases/:id            {title?, closesAt?|null}
POST /admin/api/canvases/:id/close
POST /admin/api/strokes/remove | restore {ids:[...]} or {canvasId, bySessionOf: strokeId}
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
Keys: B brushes, [ ] size, Ctrl+Z undo, H hand, 0 home, +/- zoom. Works at 360 px wide; 44 px touch targets; aria-labels; respects reduced motion.
A stroke shows at once and is swapped for the server copy; if refused, it fades out and says why.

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
