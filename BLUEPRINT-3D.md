# Infinite Canvas: turning solids (blueprint)

An addition to `BLUEPRINT.md`, which still rules everything not named here. Written against v0.13.0.
Items marked **(call)** are the author's choices, not the owner's; change them if the owner says so.

## 0. The space redesign (v0.1.6.0 to v0.2.0.0): this section wins over everything below it

- **No shared origin.** Every shape has its own front canvas, sheet `<solid>-front`; Flat keeps the root sheet and all older
  drawings. The page opens on the shape you used last, at that shape's origin.
- **Space.** Zooming out past the end of the flat zoom, `T`, or Spin takes you out of the canvas into dark space, seamlessly. Flat is in the
  middle; the shapes float around it by number of faces, fewest at the top, going clockwise. `O` shows all of them. A click glides
  into a shape's front canvas; a drag turns a shape in place, with its drawings on the faces.
- **Spin.** One shape in front. **Snap** (locked): letting go glides to the nearest face. **Unlocked**: it stays where you leave it.
  The lock button or `L` switches. This replaces free roam and the turning handle; the Shape picker is gone too.
- **Z-Axis lines** run into the shape and are visible while it turns (`src/dives.js`, `dive-layer.js`).
- **3D brush.** X, Y and Z are the directions of the face in front (Z goes from it into the volume). Free Hand paints on the plane that
  faces the person; X + Y, X + Z and Y + Z on a plane of the shape. The tip stays under the pointer. Ctrl swaps out X, Shift swaps out Y; on a plane
  without that direction the key leads to the third plane. The new plane goes through the tip. A plane seen almost from the side moves the brush
  into the depth instead (`EDGE_ON` in `brush-planes.js`). Three colored lines run from the tip to a point on the wall behind it along X, Y and Z.
  The brush has the whole space, inside the volume, past its walls and behind it;
  no mark is ever cut at a wall. (v1.6)
- **The open volume (Free) has depth. (v1.6)** The eye is 1.9 body radii from the middle, so the back is smaller than the front
  (`volume-look.js`). Each wall is a plane that goes on past its edges and fades out. Smaller drawings lie nested towards the middle, bigger ones
  further out. Zooming moves only the drawings, never the frame of the volume: they grow from the middle, dissolve on the walls in front
  once they are too big, and stay large on the walls at the back.
- **A shape for every whole Z. (v1.10)** At Z = n the shape of n is as big as the volume; it grows with the drawings until the person has passed
  through it (`zoom-shapes.js`). Free and Fly always show them. The Guides button shows them on a flat face too; there the front of each shape has its
  true size on the canvas, and only its depth is in perspective.
- **Fly. (v1.8)** The corner switch is `Face | Free | Fly`. Fly is the picture of Free with the eye somewhere else (`volume-fly.js`), so going over
  to it moves nothing. A drag looks around without any limit (no level horizon since v1.10), W A S D or the arrows fly, E and Q go up and down, Shift is faster, the wheel flies
  forward and back; two fingers move, a pinch flies. F lands on the nearest face (the one the bar names), 0 goes back in front of the volume, the
  small shape turns the volume where it is seen. With the 3D brush on a drag paints, the right button looks, and Shift and Ctrl belong to the brush;
  nobody flies in the middle of a line. A free hand line is as deep as the middle of the volume, or at arm's length once that is closer. Reduced
  motion: no gliding. The eye stays within 4 times its distance in Free. Links add `e=x_y_z`, the place of the eye in those distances. Without WebGL 2
  there is no perspective and so no Fly; the switch hides it. The volume in the view is `shift` in `volume-look.js`; everything that is painted or
  picked goes through it.
- **A turn ends on the flat canvas itself. (v1.6)** The new canvas is painted before the turn is over and is on the wall already when it
  stops (`volume-ends.js`). A 3D mark lies in the closed volume exactly where the flat face shows it (`shiftOf`, tested against `castOffset`).
  While the new face is still loading, the turn slows down half way instead of landing on an empty face.
- **Links to the open volume. (v1.6)** Share in Free adds the turn as `r=qx_qy_qz_qw` to `s`, `f`, `x`, `y`, `z`; the link opens Free at once.
- **3D marks on faces.** Every flat face shows the marks in the air as seen from that face's side (`src/face-cast.js`), so the opposite
  face shows them mirrored. They are pictures of the mark: the eraser and moderators work on the real one.
  Far from 0, 0 a mark belongs to an X, Y of its own (`ax`, `ay`, shared with its neighbors), and every face shows it around there, as the volume does.
- **Spaces. (v2.0, instead of claimed spaces)** A space is a small shape with canvases of its own that lies on a face, or inside another
  space (at most 5 deep). `z` (0 to 12) is the zoom at which its front face is 256 px wide; inside, that face reaches `FACE_UNIT` to each side
  of 0, 0, so zooming in on it goes through without a jump (`goInside`, `goOutside` in `public/shared/spaces.js`). It keeps a circle around
  itself free; marks made more than 3 zoom steps further out are background and do not count. On the big canvas the middle (1440) stays free.
  From outside one sees its front face, in the volume on the wall. Only the owner and the people they invite draw there; a public one is open
  to everybody, who pay with ink. All members may place spaces in it.
- One face unit (the inner radius of a face) is 720 canvas pixels (`FACE_UNIT` in `space-layout.js`).
- Never more than `MAX_LAYER_GAP` zoom steps of tiles are asked for at once, or a far jump freezes the page.

## 1. What the owner asked for (first version)

- The page opens as the flat canvas it is today. Nothing about it changes.
- You can choose a solid: tetrahedron, cube, octahedron, dodecahedron, icosahedron.
- The view snaps square-on to a face, and a face seen square-on looks exactly like the flat canvas.
- Turning by hand reveals that it was a solid.
- **Every face is its own endless canvas. The front face of every solid is the Origin face: the canvas
  shown now.** Existing drawings stay where they are.

Failure, even if it works: the flat canvas gets slower or shifts by a pixel; you can see edges when square-on;
a Safe Mode drawing shows for one frame while turning; a face lands upside down.

Not in scope of the first version: drawing while turned, lines that cross an edge, custom solids, sharing a
half-turned angle, WebGL for the solid.

## 2. Approaches considered

| Approach | Result |
|---|---|
| **Own endless canvas per face** | **Owner's pick.** Keeps pan and zoom endless and current art untouched |
| One drawing wrapped round the solid | Rejected: no longer endless, art must be cut or bent |
| One shared 3D space | Rejected: messy to look at, hardest to moderate |

Two building choices **(call)**:

- **Straight-on projection, no perspective.** A tilted flat face is then an exact 2D affine transform, so Canvas 2D
  draws it with `setTransform` + `clip` + `drawImage`. No library, no triangle slicing, seams meet exactly.
- **A face is stored as a child row in `canvases`**, not as a `face` column on `strokes`. Tiles, the spatial index,
  the tile cache, echoes, Safe Mode and flagged scans are all keyed by canvas id already, so they work per face as is.

## 3. Words

- **Root**: the canvas row that exists today. It is the Origin face, face 0 of every solid.
- **Sheet**: any one endless canvas: the root, or a child row for another face.
- **Face key**: `<solid>-<n>`, for example `cube-3`, `n` from 1 to faces-1. Face 0 has no key; it is the root.
- Faces of different solids are different sheets **(call)**: `cube-1` and `dodecahedron-1` do not share drawings.
- **Flat view**: square-on, today's renderer. **Lifted view**: the solid is visible and can be turned.

## 4. Geometry (`public/shared/solids.js`, pure, tested, used by browser and server)

Coordinates: X right, Y down, Z away from the viewer. Front normal is `(0, 0, -1)`.

Build from standard vertex lists (golden ratio for the last two), find the faces, turn the solid so face 0 is in front
with a corner pointing up (cube: top edge level). Verified numbers:

| Solid | Corners | Faces | Sides | solid radius / face inradius | centre-to-face / face inradius | Most faces visible |
|---|---|---|---|---|---|---|
| tetrahedron | 4 | 4 | 3 | 2.1213 | 0.7071 | 3 |
| cube | 8 | 6 | 4 | 1.7321 | 1.0000 | 3 |
| octahedron | 6 | 8 | 3 | 2.4495 | 1.4142 | 4 |
| dodecahedron | 20 | 12 | 5 | 2.0361 | 1.6180 | 6 |
| icosahedron | 12 | 20 | 3 | 3.2946 | 2.6180 | 10 |

**Face order is permanent, because face keys are stored in the database.** Sort by angle from the front, then clockwise
from straight up (0-360), both rounded to 0.01 degrees. Angle from front, then clockwise positions in order:

```
tetrahedron   0:[0]  109.47:[60,180,300]
cube          0:[0]  90:[0,90,180,270]  180:[0]          -> 1 top, 2 right, 3 bottom, 4 left, 5 back
octahedron    0:[0]  70.53:[60,180,300]  109.47:[0,120,240]  180:[0]
dodecahedron  0:[0]  63.43:[36,108,180,252,324]  116.57:[0,72,144,216,288]  180:[0]
icosahedron   0:[0]  41.81:[60,180,300]  70.53:[22.24,97.76,142.24,217.76,262.24,337.76]
              109.47:[37.76,82.24,157.76,202.24,277.76,322.24]  138.19:[0,120,240]  180:[0]
```

Each face has a frame: `n` outward, `U` = the sheet's right, `V` = the sheet's down, with `U x V = -n`. Get it by the
shortest turn that carries the front normal to `n`; for a back face at 180, a half turn about the vertical axis. So dragging
straight to a neighbor arrives with writing upright, with no extra roll. Compute each outline in its own `U,V` from the real
corners; do not assume it is a regular shape in a fixed position.

Exports: `SOLIDS`, `faceCount(solid)`, `getSolid(solid)` -> `{faces:[{n,U,V,c,poly}], radius}` in units where the face
inradius is 1, `parseFaceKey(key)` (strict allowlist, else null), `faceKey(solid, n)`.

## 5. From flat to lifted

One size does all the work: `r = half the viewport diagonal + 2 px` is the face inradius on screen at scale 1. The outline
then always lies outside the window, so at scale 1 and no rotation the edges cannot be seen and the picture is today's.

- Each sheet keeps its own camera for this visit: `cam[f] = {x, y, zoom}`. A sheet not visited yet starts at (0, 0), zoom 1,
  so a turned solid shows the middle of each blank or unvisited face. **(call)** A face you have been to shows where you left it.
- `M` = 3x3 rotation (kept as a unit quaternion, renormalized each step). `k` = solid scale, 1 when flat,
  `kFit = 0.46 * min(vw, vh) / (r * radius)` when lifted.
- Face point `(u, v)` in px maps to screen as `centre + k * (M * (c*r + u*U + v*V)).xy`. That gives the six `setTransform`
  numbers directly. World point = `cam + (u, v) / cam.zoom`.
- A face is drawn when `(M*n).z < -0.01`. Because solids are convex, visible faces never overlap; no sorting needed.
- Landing on face `f` means `M*U = X`, `M*V = Y`, `k = 1`. Then switch to the flat view with `cam[f]`.
- Lifting starts at exactly the flat picture, so there must be no visible jump on the first frame in or out.

## 6. Drawing the lifted view

- `public/js/solid-view.js`: owns `M`, `k`, animation, and the lifted frame. `renderer.js` calls it instead of the flat path
  only while lifted. The flat path must not gain work: no per-frame checks beyond one boolean.
- `public/js/face-textures.js`: each visible face is painted to its own offscreen canvas through the existing background and
  tile code with a stand-in camera (`cam[f]` with zoom times `k`), then placed with its transform, clipped to its outline.
  Turning only re-places finished pictures. Repaint a face only when its tiles, Safe Mode, time or live strokes change, at most 2 per frame.
- Picture side: `min(1024, size on screen * dpr)`, 768 when more than 6 faces show. Total for all faces under 40 MB. Free them
  2 s after landing.
- During the first and last part of a lift the front face is large. Lay a snapshot of the flat frame over it with the same transform
  and fade it out, so it never turns blurry. Drop the snapshot at once if Safe Mode or a removal changes.
- One tile store per visible sheet, using `createTileStore`'s own options with a small raster budget. Do not fetch tiles for a face that
  has no sheet yet; it is blank. Tile level stops at -12; the drawing scale does not, so lifting from zoom -12 must not jump.
- `public/shared/background.js` is unchanged, and every face uses the same color field. **(call)** Faces are told apart by light: black
  at up to 20%, by how far the face tilts away, 0 when square-on. Edges are a thin line that fades in with the lift.
- Behind the solid: one calm color taken from the current background, slightly darkened. No stars, no scene.
- Overlap neighbors by about 0.5 px when clipping so no hairline gaps show.

## 7. Controls (first version; section 0 replaces the picker, the handle and free roam)

- **Shape button** in the toolbar opens a small picker: Flat, Tetrahedron, Cube, Octahedron, Dodecahedron, Icosahedron, each with a
  line icon drawn from `solids.js`. It is a radio group. A bare page load is always Flat.
- **Turning handle**: a small live copy of the solid, about 56 px (44 px minimum target), shown when a solid is chosen. Drag it to lift and
  turn. Click a face on it to snap there. The ring around it rolls the solid.
- **Lifted**: drag anywhere to turn, along any axis with no locked angles (turn about the screen axes, one solid radius of drag = 1 radian).
  Shift holds the turn to one axis. Two-finger twist rolls. Wheel or pinch changes the size (0.6 to 2.5 x `kFit`); zooming in past the
  top lands on the face under the pointer. Click a face to snap to it.
- **Letting go**: within 14 degrees of a face it lands on it. Otherwise it keeps a little spin, slows within 600 ms and stays put.
- **Snapping** takes about 520 ms, eased, by the shortest turn, always ending upright. From one flat face to another it lifts, turns and
  lands in about 900 ms. A new press at any moment takes over at the current angle.
- Keys: `T` lifts or lands on the nearest face; arrows turn 15 degrees while lifted; `Enter` lands; `Esc` returns to the face you left.
  Existing keys keep their meaning. `prefers-reduced-motion`: no spin, 120 ms cross-fade instead of turning.
- **While lifted nobody can draw, erase or pick a color.** The brush cursor is hidden and the toolbar is dimmed but still readable.
  A stroke in progress finishes before a lift; a second finger or an interrupted touch must not leave a mark.
- Show the face by name near the coordinates: `Cube · Face 3`. The faces of the small shape and of the open volume carry their numbers
  like a spindown die: 1 is the front, and every number shares an edge with the one before it. Only labels use these numbers;
  keys and links keep the permanent index. Screen readers get the same text when it lands.
- Flat has nothing to turn: with Flat chosen there is no handle, and `T` opens the picker.

**Links.** Add `s` (solid) and `f` (face number): `?s=cube&f=3&x=..&y=..&z=..`. Leave both out for Flat. Old links work unchanged. A bad `s` or
`f` falls back to Flat. Sharing in Free also keeps the turn (section 0).

## 8. Server

### Tables
```
canvases  + parent_id INTEGER NULL REFERENCES canvases(id)
          + face TEXT NULL                       -- 'cube-3'; NULL on a root
          + total_bytes INTEGER, total_strokes INTEGER   -- roots only: all sheets added up
unique (parent_id, face) where parent_id is not null
idx_canvases_one_open  -> rebuild with  WHERE state = 'open' AND parent_id IS NULL
```
The migration runs once, in one transaction, and sets totals from the current values. Take a copy of the database first
(`VACUUM INTO` a file in `data/`), and refuse to go on if the copy fails. Running it twice must be harmless.

### Rules
- A sheet row is made on the **first accepted stroke** on that face, inside the stroke's own transaction, after rate, budget, size and state
  checks pass. Refused strokes and page views never make rows. At most 56 child sheets per root (45 faces, 5 fronts and 6 for the 3D brush).
- Size limit, closing, schedule and grace period are decided by the **root**. `closeCanvas` updates the root and its children in one
  statement, so `state` is right on every row. When the canvas is full, all faces are full.
- Budgets and rate limits are per person, as now. Using more faces gives nobody more ink.
- Every list, "latest" and "open" query adds `parent_id IS NULL`. A sheet never appears in the gallery, admin or moderator lists.
- Add, undo, remove and restore change `bytes`, `stroke_count` and `rev` on the sheet, and the totals on the root.

### Traps found in today's code
1. `spatial-index.js` compares `canvas.stroke_count` with the count passed after each stroke. Give it the **sheet's own** count and
   `rev`, never the root totals, or it rebuilds the whole index on every request.
2. `MAX_INDEXED_CANVASES = 2` would thrash with 10 faces showing. Limit by total strokes held (about 400,000) instead of by count.
3. `events.emit(canvasId, ...)` is called from the public, admin and moderator routes. Send everything through one helper that finds the root, emits on
   the root's channel, and adds `canvasId` (the sheet). One page keeps one event stream.
4. `bySessionOf` removal and `session-count` look at one canvas. They must cover all sheets of the root, or a spammer's other faces survive.
5. `scanCanvas` in `flagged.js` caches by one canvas's `rev`. Scan per sheet and merge.
6. The stroke route's safety check and its `flags` event must use the sheet id, not the id in the URL.

### API
| Route | Change |
|---|---|
| `GET /api/state`, `GET /api/canvases/:id` | add `sheets: [{face, id, strokeCount}]`; sizes are totals; `timeRange` covers all sheets; a child id gives 404 |
| `POST /api/canvases/:rootId/strokes` | optional `face`; unknown key 400; the answer includes `canvasId` of the sheet; a child id in the URL gives 404 |
| `GET /api/canvases/:sheetId/tiles/...` | unchanged; closed state read from the row |
| `GET /api/events?canvas=:rootId` | events carry `canvasId`; new `sheet` event `{face, id}` when a sheet is made |
| flagged lists (admin, moderator) | entries add `face`; their links include `s` and `f` |

## 9. The rest of the site

- **Safe Mode** applies to every face, the handle, snapshots and textures. Flags already come from the server per stroke; no new detection.
- **Gallery viewer, moderation views**: same picker, handle and turning. The time bar drives all faces together.
- **Moderators** can remove, restore, erase and mark safe on any face. The flagged panel shows all faces of a canvas in one list.
- **Undo** keeps one order across faces. If the stroke is on another face, say `Undone on another face`.
- Home (`0`) goes to (0,0,0) of the current face. Hidden-drawing glints, coordinates and prefetch work in the flat view only.

## 10. Speed and size goals (measure, record in `docs/STATUS.md`)

| What | Goal |
|---|---|
| Flat view, no solid chosen | same pixels and same frame time as before, within noise |
| Extra script | under 30 KB before gzip; `solid-view.js` and textures loaded on first use |
| Turning, icosahedron, 10 faces with drawings | median frame under 17 ms, worst under 50 ms on a laptop with GPU |
| First lift | under 150 ms to first moving frame, even before other faces load |
| Phone, 360 px, dodecahedron | usable, median frame under 33 ms |
| Stroke post at 150k strokes | no slower than before |

## 11. Tests (existing ones stay as they are)

- Geometry: every number and order list in section 4; frames at right angles and right-handed as stated; the outline contains the whole
  viewport at scale 1 for 360x800, 1440x900 and 2560x1080; neighbors share both edge corners on screen within 0.01 px at random angles;
  landing transform is the identity within 1e-9; a round trip from screen to world to screen; no jump over the back-face half turn.
- Server: migration on a copy of an old database, and again; lazy sheet creation; two first strokes on one face give one sheet; refused strokes make no
  row; full, scheduled and master closing across sheets; totals after add, undo, remove, restore; spammer removal across faces; lists never show a sheet;
  bad face keys (`cube-0`, `cube-6`, `cube-01`, `__proto__`, long strings); foreign-origin and signed-out writes still refused.
- Index: no rebuild caused by a stroke on another face (count rebuilds).
- Browser, by private headless Chrome: flat screenshots before and after are byte-equal; first and last lifted frames match flat; with Safe Mode on no flagged
  stroke in any frame of a full turn; drawing blocked while lifted; second finger mid-stroke leaves no mark.
- Every solid, every face: snap there, draw one letter, turn away, return: letter upright and in the same place.

## 12. Milestones: one commit each, tests green, version bumped

1. **Geometry**: `solids.js` and its tests.
2. **Server sheets**: migration with backup, sheet rules, all six traps, tests.
3. **Faces while flat**: picker, links, a camera per sheet, drawing on any face, live updates. The site is already useful here.
4. **Turning**: lifted view, handle, snapping, letting go, keys, reduced motion.
5. **Everything else**: gallery, time bar, moderators, flagged panel, Safe Mode checks over a full turn.
6. **Polish**: section 10 measurements, phone at 360 px, real screenshots looked at by eye, `BLUEPRINT.md`, `README` and `docs/STATUS.md` brought up to date.

Work on `dev`, never push to `main`, files under about 300 lines, no npm packages, and never touch `data/` apart from the migration's own backup.
Try the migration on a copy of the database first. Do not open the live database with half-finished code.

## 3D brush (added in v0.1.4.0)

A brush that paints in the air around a shape while it is in front. How it moves and where its marks show: section 0.

- Each solid (also Flat) has one extra child sheet, `<solid>-space`, made on its first 3D stroke. A 3D stroke is a normal
  `strokes` row, so ink, limits, undo, erase, stats, moderation and Safe Mode work as for any other stroke.
- `view: {r: quaternion, d: distance, z?: depths}` says where it sits. The points lie on a plane that faced the artist:
  `world = R*x + D*y + F*(d + z)`, 360 canvas units per space unit. `z` holds one depth per point, packed like `pts`.
- A new stroke lies in front of the shape, or at the depth of the mark it starts on. Scrolling while painting changes the depth along the line.
- While painting, everything behind the new mark is painted once and kept. While turning on a slow device, brush textures
  become plain lines until the view rests.
- Safe Mode judges a drawing from the direction it was painted from. Links to one carry `&v=`.
- Controls: B or the 3D Brush button. Left drag or one finger paints, right drag or two fingers turn, Space turns for a moment.
