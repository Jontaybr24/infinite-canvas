# Infinite Canvas

A shared, endless drawing surface built with zero npm dependencies: Node 22 (`http`, `node:sqlite`, `node:crypto`), plain ES modules, HTML5 Canvas 2D, and Server-Sent Events.

Anyone can leave a mark on the active canvas. When it fills up, reaches its scheduled closing time, or is closed by the master, it becomes complete (view-only) and moves into the Gallery (`/gallery`). The master starts the next canvas.

## Requirements

- Node.js `>= 22.13` (uses built-in `node:sqlite` and `--env-file-if-exists`)

## Run locally

```bash
cp .env.example .env
# Edit .env and set MASTER_PASSWORD to enable /admin
npm start
```

For development with auto-reload:

```bash
npm run dev
```

Run the test suite:

```bash
npm test
```

Open `http://localhost:3000/` for the live canvas, `/gallery` for completed canvases & contributor attribution, `/whats-new` for user-facing patch notes, and `/login` to sign in (artists, moderators and the owner).

**First sign-in as the owner:** open `/master/init` once, choose your username and enter `MASTER_PASSWORD`. From then on sign in at `/login`; the page opens only once. Until then the username is `master`. Forgot the username? Run `node scripts/forget-master-name.js` and open `/master/init` again.

### Install as a Web App (PWA)

Infinite Canvas ships with a Web App Manifest (`/manifest.webmanifest`), PNG app icons (`/icons/icon-192.png`, `/icons/icon-512.png`), and a network-first static shell Service Worker (`/sw.js`). On supported desktop and mobile browsers, click **Install App** in the top-right bar or use the browser's **Add to Home Screen / Install** menu.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `MASTER_PASSWORD` | *(empty)* | Password for `/admin`. While empty, every `/admin` route returns `404`. Refuses `devpass` when `NODE_ENV=production`. |
| `PORT` | `3000` | HTTP listen port (`8080` in Docker). |
| `DATA_DIR` | `./data` | Directory for `canvas.db`, the signing key `secret.key` and the key for notifications `push.key`. |
| `CANVAS_MAX_MB` | `50` | Maximum live stroke data per canvas in MB before it closes automatically. |
| `TRUST_PROXY` | `0` | Set to `1` only behind your own reverse proxy so the last `X-Forwarded-For` entry and `X-Forwarded-Proto` are trusted. |
| `NODE_ENV` | `development` | Set to `production` in production deployments. |

## Run with Docker

```bash
docker build -t infinite-canvas .
docker run -d \
  --name infinite-canvas \
  -p 8080:8080 \
  -e MASTER_PASSWORD="change-me-to-a-strong-password" \
  -e TRUST_PROXY=0 \
  -v infinite-canvas-data:/data \
  infinite-canvas
```

## Reverse proxy

When running behind Nginx, Caddy, or another reverse proxy:

1. Set `TRUST_PROXY=1` and make sure the proxy appends the real client IP to `X-Forwarded-For` and forwards `X-Forwarded-Proto` and `Host`. Without it all visitors count as one network and share one ink tank and one daily limit (1,800 marks), so soon nobody but the owner can draw; the server says so in its log.
2. Disable response buffering for `/api/events` so Server-Sent Events stream immediately (the server sends `X-Accel-Buffering: no` and a 25 s heartbeat).

Example Nginx location block:

```nginx
location / {
  proxy_pass http://127.0.0.1:8080;
  proxy_http_version 1.1;
  proxy_set_header Host $http_host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 3600s;
}
```

## Backup of `data/`

The SQLite database runs in WAL mode (`data/canvas.db`, `canvas.db-wal`, `canvas.db-shm`). Do not copy `canvas.db` with plain `cp` while the server is running.

Use the included WAL-safe backup script (runs `VACUUM INTO` into `data/backups/` by default):

```bash
node scripts/backup.js ./data ./backups
```

Or in Docker:

```bash
docker exec infinite-canvas node scripts/backup.js
```

The first start of v1.0 on an older database makes it smaller and saves a copy first as `data/backups/pre-1.0-<time>-canvas.db`. It needs free disk space of about three times the database, once. The first start of v2.0 also saves a copy, as `pre-2.0-<time>-canvas.db`, and so does the first start of v2.1 (`pre-2.1-…`). To go back to an older version, put that copy back as `canvas.db`.

Since v1.9 old marks are packed in the background, which makes the database about five times smaller. The first start saves a copy first as `data/backups/pre-1.9-<time>-canvas.db` and then packs for a few minutes while the site runs. Older versions cannot read packed marks: to go back, put that copy back.

Of the copies the server makes itself (`pre-…`) the newest three are kept. Copies made with the script are never deleted; remove old ones when you no longer need them.

Notifications about reports (menu, "Notify me about reports") need https. On iPhones and iPads the site has to be on the Home Screen. The server sends them to the push service of the browser (Google, Apple, Mozilla or Microsoft), which cannot read them.

Keep `data/secret.key` alongside backups if you want existing visitor sessions and IP rate-limit hashes to stay consistent across restores.

## One canvas as a file

In `/master`, under All Canvases, **Export** saves a canvas (also the live one) as a `.canvas.gz` file: every face, the 3D marks, what Safe Mode and the moderators said about each mark, and which drawings were reported. Artists are only numbered in it. Names, accounts, visitor and network keys, notes of reports and erased marks stay out. A full canvas is about 50 MB.

**Import Canvas** adds such a file as a finished canvas to the Gallery, where everybody can see it. It never changes another canvas, and a damaged file leaves nothing behind. Behind nginx the import needs `client_max_body_size 200m;`, other proxies have similar limits.

The file is gzipped text with one JSON object per line; `src/canvas-file.js` describes it. It is no backup of the site: accounts and settings are not in it.

## Controls

- **Mouse**: drag to draw, wheel to zoom at cursor, Space / middle / right drag to pan
- **Touch**: one finger draws, two fingers pan and pinch-zoom
- **Trackpad**: scroll pans, pinch (`Ctrl` + wheel) zooms
- **All Shapes**: at the outermost layer zoom out a second time, or press `O`, to see all six shapes. Drag a shape to turn it, click it to glide into its front canvas. Every face of every shape is its own endless canvas.
- **Face | Free | Fly**: the switch in the corner (`T` goes between Face and Free). **Free** opens the volume: every face shows its canvas at the same X, Y and Z, so the same square on all faces of the cube closes to a cube. Turn it with the small shape in the corner or by dragging. In **Face** the small shape lights up the face it will snap to and turns there when you let go, inside the volume and at the same X, Y and Z. `Enter` lands on the face in front, `[` `]` go face by face.
- **Fly**: goes anywhere, through the shape and out the other side. Drag to look around, `W` `A` `S` `D` or the arrow keys fly, `E` / `Q` go up and down, `Shift` is faster, the wheel flies forward and back, `F` lands on the nearest face, `0` goes back in front of the shape. Touch: one finger looks, two fingers move, a pinch flies.
- **3D brush**: in Free or Fly, press `B` to paint in the air. Free Hand paints facing you; X + Y, X + Z and Y + Z paint on a plane of the face in front. `Ctrl` swaps out X and `Shift` swaps out Y, also in the middle of a line. Three lines show where the brush is. The marks also show on every flat face, seen from its side.
- **Shortcuts on a canvas**: `B` brushes, `E` eraser, `I` eyedropper, `L` lock size, `[` `]` size, `Ctrl+Z` undo, `H` hand tool, `0` Origin (0, 0, 0 of the first face), `+` / `-` zoom
