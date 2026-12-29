# Status

## Completed
- v0.1.0: Blueprint and color field (`public/shared/background.js`).
- v0.2.0 (Milestone 1): `src/config.js`, `src/db.js`, `public/shared/brushes/meta.js`, `public/shared/codec.js`, `src/canvases.js`, `src/strokes.js`, `src/budget.js`, plus unit tests (`test/codec.test.js`, `test/core.test.js`).
- v0.3.0 (Milestone 2): `src/auth.js`, `src/events.js`, `src/routes.js`, `server.js`, plus HTTP/SSE integration tests (`test/http.test.js`).
- v0.4.0 (Milestone 3): `public/js/camera.js`, `public/js/renderer.js`, `public/js/input.js`, `public/js/net.js`, `public/js/toolbar.js`, `public/js/main.js`, `public/css/style.css`, `public/index.html`, line brushes (`public/shared/brushes/line.js`, `rng.js`, `index.js`), plus tests (`test/client-core.test.js`).
- v0.5.0 (Milestone 4): All 22 brushes (`pressure.js`, `dry.js`, `wet.js`, `air.js`), grouped brush picker with rendered samples, 24 swatches + custom + recent colors, opacity, live ink level meter, undo, and refusal messages (`public/js/palette.js`, `toolbar.js`, `main.js`).
- v0.6.0 (Milestone 5): Closing-soon / complete / new-canvas notices with dismiss & threshold re-show (`public/js/notices.js`), Gallery list with live-rendered home previews (`public/gallery.html`, `public/js/gallery.js`), and read-only past canvas viewer (`public/view.html`, `public/js/view.js`).
- v0.7.0 (Milestone 6): Master login (`admin/login.html`), dashboard (`admin/index.html`, `admin/admin.js`, `admin/admin.css`), and live moderation overlay for open & closed canvases (`admin/canvas.html`, `admin/moderate.js`) with click/box selection, remove, remove-all-by-visitor with count confirmation, and undo restore.
- v0.8.0 (Milestone 7): `README.md` (local run, Docker, env vars, reverse proxy, WAL-safe backup, controls), 360 px mobile layout polish (`public/css/style.css`, `admin/admin.css`), expanded daily-limit & post-close tests, full test pass.
- v0.8.1 (Polish): Smoothed fast strokes with midpoint quadratic curves across all 22 brushes (`public/shared/brushes/rng.js`, `line.js`, `pressure.js`, `dry.js`, `index.js`) and guarded empty coalesced pointer events (`public/js/input.js`); added neutral SVG tab icon (`public/favicon.svg`) linked on all pages and served at `/favicon.ico`; split `src/routes.js` (`src/http-utils.js`, `src/admin-routes.js`, `src/routes.js`) and `public/js/renderer.js` (`public/js/tiles.js`, `public/js/renderer.js`) under 300 lines each; copied `scripts/` into `Dockerfile` and updated `README.md`.
- v0.8.2 (Fix): Changed `Referrer-Policy` from `no-referrer` to `same-origin` in `src/http-utils.js` so browsers send the real `Origin` header (instead of `Origin: null`) when submitting the `/admin/login` HTML form.
- v0.9.0 (Feature & UI): Futuristic hyperspace glass/neon HUD chrome on live/viewer pages and full dark hyperspace theme on Gallery, Sign-in, and Admin Mission Control; overhauled canvas deployment flow (`admin/index.html`, `admin/admin.js`, `admin/admin.css`, `admin/login.html`) with top-priority launch when idle, one-click duration presets, live timer, inline close confirm, and Deploy & Open Live; added shareable 3D `(X, Y, Z)` coordinate links (`?x=&y=&z=`, `z = log2(zoom)`) with live HUD readout, one-click Copy Link, and Warp popover (`public/js/camera.js`, `public/js/coords-hud.js`, wired into `main.js` and `view.js`).
- v0.9.1 (Fix): Eliminated subpixel tile grid seams visible through solid ink when zooming by snapping tile and fallback draw rectangles to exact integer physical device pixels with shared rounded edges (`public/js/tiles.js`, `public/js/renderer.js`, `test/client-core.test.js`).
- v0.9.2 (Polish & UX): Added `public/js/bg-smooth.js` (coarse float Gaussian de-stepping + WebGL1 C² cubic B-spline upsampling + TPDF IGN dithering with 2D CPU fallback) to eliminate 8-bit background gradient banding without modifying `public/shared/background.js`; labeled ink meter with live percentage and low/empty states (`public/js/toolbar.js`, `public/css/style.css`); fixed Hand toggle lingering highlight/focus & Space keyup reactivation (`toolbar.js`, `input.js`, `style.css`); widened zoom-out drawing limit from `2^-2` to `2^-5` (`src/config.js`, `public/shared/codec.js`, `public/js/camera.js`, `BLUEPRINT.md`).

## Remaining
- All blueprint milestones (1–7) are complete.

## Blueprint Notes
- Per owner direction (v0.9.0), updated `BLUEPRINT.md` to permit futuristic hyperspace UI chrome (full dark theme on Gallery/Admin/Login while keeping `public/shared/background.js` and its pure white home view untouched) and explicit shareable `?x=&y=&z=` coordinate links (bare `/` and `/gallery/:id` still open at `(0, 0, 0)` and never mutate the address bar while panning/zooming).
- `admin/login.html` submits via standard HTML form POST (`application/x-www-form-urlencoded`, plus `POST /admin/login` also accepts `application/json`) with same-origin check so zero admin JS is ever served to logged-out visitors and CSP stays `default-src 'self'` with no inline scripts.
- `admin/canvas.html` loads the public viewer modules (`/js/view.js`) plus `/admin/moderate.js` so `public/view.html` remains completely free of any `/admin` reference.
- `src/routes.js` was split into `src/routes.js`, `src/admin-routes.js`, and `src/http-utils.js`, and `public/js/renderer.js` was split into `public/js/renderer.js`, `public/js/tiles.js`, and `public/js/bg-smooth.js`, keeping each under ~300 lines.
- Per owner direction (v0.9.2), widened `DRAW_ZOOM_MIN` from `2^-2` to `2^-5` (and matching `Q_MAX`) so zoomed-out drawing is less restrictive while preserving ink-tank area protection; kept `public/shared/background.js` untouched and implemented banding elimination purely in `public/js/bg-smooth.js`.

## Known Problems
- None.
