// The volume: all canvases of a shape at once. Each face is a wall that shows its canvas at the same
// X, Y and Z, and a drawing lies as deep in the volume as it reaches out from the middle. So the same
// square on all six faces of the cube closes to a cube, and smaller drawings nest inside bigger ones.
// How that is seen, and how a face square in front becomes exactly its flat canvas, is in volume-look.js.

import { getShape } from './space-layout.js';

const JOIN_Z = 0.75; // drawings made at zooms further apart than this are not taken for one
const lerp = (a, b, t) => a + (b - a) * t;

// Size of a volume on the screen. `wall` is how far a wall reaches from its middle in pixels of the canvas,
// `lens` how much smaller the whole is shown. Open (turned freely) all of it fits on the screen; closed (one
// face) the wall reaches past the corners of the screen, so the person is inside.
export function volumeSize(name, vw, vh, open, room = vh) {
  const shut = Math.hypot(vw, vh) / 2 + 4;
  const free = Math.min(vw, vh) / 2;
  const fit = Math.min(1, Math.min(0.495 * vw, 0.55 * room) / (getShape(name).radius * free));
  return { wall: shut * (free / shut) ** open, lens: fit ** open };
}

// The edges of a face as [a, b]: a * x + b * y is 1 on the edge. Asked for every point of every stroke.
const edges = new WeakMap();
export function edgesOf(face) {
  if (!edges.has(face)) {
    edges.set(face, face.poly.map(([ax, ay], i) => {
      const [bx, by] = face.poly[(i + 1) % face.poly.length];
      const k = (by - ay) * ax + (ax - bx) * ay; // negative when the corners run the other way round
      return [(by - ay) / k, (ax - bx) / k];
    }));
  }
  return edges.get(face);
}

// How big the copy of a face is whose edge goes through (x, y), in the unit of x and y.
export function reachOf(face, x, y) {
  let most = 0;
  for (const [a, b] of edgesOf(face)) { const r = a * x + b * y; if (r > most) most = r; }
  return most;
}

// Strokes that lie over or in each other and were made at about the same zoom are one drawing.
// `items`: [{ box: { minx, maxx, miny, maxy }, z }]. Returns lists of indexes.
export function groupDrawings(items, use = items.map((_, i) => i)) {
  const parent = Int32Array.from(items, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const order = use.slice().sort((a, b) => items[a].box.minx - items[b].box.minx);
  let open = []; // those that still reach as far right as the one looked at
  for (const i of order) {
    const q = items[i];
    open = open.filter((j) => items[j].box.maxx >= q.box.minx);
    for (const j of open) {
      const p = items[j];
      if (q.box.miny > p.box.maxy || q.box.maxy < p.box.miny || Math.abs(p.z - q.z) > JOIN_Z) continue;
      parent[find(j)] = find(i);
    }
    open.push(i);
  }
  const groups = new Map();
  for (const i of use) { const k = find(i); if (groups.has(k)) groups.get(k).push(i); else groups.set(k, [i]); }
  return [...groups.values()];
}

// Is (x, y) under the paint of `b`? `w` is the width of an opaque stroke, or 0.
function covered(x, y, b) {
  const far = (b.w / 2) ** 2;
  const { pts } = b;
  for (let i = 0; i < pts.length; i += 2) {
    const j = Math.min(i + 2, pts.length - 2);
    const dx = pts[j] - pts[i], dy = pts[j + 1] - pts[i + 1];
    const t = Math.max(0, Math.min(1, ((x - pts[i]) * dx + (y - pts[i + 1]) * dy) / (dx * dx + dy * dy || 1)));
    if ((pts[i] + dx * t - x) ** 2 + (pts[i + 1] + dy * t - y) ** 2 <= far) return true;
  }
  return false;
}

// How far out a line [x0, y0, x1, y1, ...] goes, looked at in at most about 64 points
export function outerReach(face, pts) {
  let r = 0;
  const step = Math.max(2, Math.floor(pts.length / 128) * 2);
  for (let i = 0; i < pts.length; i += step) r = Math.max(r, reachOf(face, pts[i], pts[i + 1]));
  return Math.max(r, reachOf(face, pts[pts.length - 2], pts[pts.length - 1]));
}

/**
 * Sorts the strokes of one face into sheets of glass, a drawing always in one piece. `items` also have
 * `pts` = [x0, y0, x1, y1, ...] seen from the middle of the window, the width `w`, and `reach` if it is known. Returns [{ reach, items }], the wall
 * (reach = Infinity, everything that reaches as far as `wall`) last, at most `most` sheets.
 */
export function sortIntoSheets(items, face, wall, most = 4) {
  const reach = items.map((it) => it.reach ?? outerReach(face, it.pts));
  // What reaches the wall by itself needs no company
  const near = [];
  for (let i = 0; i < items.length; i++) if (reach[i] < wall) near.push(i);
  const inner = groupDrawings(items, near).map((list) => ({ list, reach: list.reduce((r, i) => Math.max(r, reach[i]), 0) }));
  inner.sort((a, b) => a.reach - b.reach);
  // Smaller drawings lie on top of bigger ones. One that was painted over by a bigger one has to stay below it.
  const wallOf = { reach: Infinity, list: [] };
  const home = new Array(items.length).fill(wallOf);
  for (const g of inner) for (const i of g.list) home[i] = g;
  const wide = [];
  for (let j = 0; j < items.length; j++) if (items[j].w > 0) wide.push(j);
  const boxes = new Float64Array(wide.length * 4); // looked at for every pair, so close together in memory
  wide.forEach((j, m) => { const b = items[j].box; boxes.set([b.minx, b.maxx, b.miny, b.maxy], m * 4); });
  for (let k = inner.length - 1; k >= 0; k--) {
    const g = inner[k];
    let to = g;
    for (const i of g.list) {
      const { box } = items[i];
      const x = (box.minx + box.maxx) / 2, y = (box.miny + box.maxy) / 2;
      for (let m = wide.length - 1; m >= 0 && wide[m] > i; m--) {
        const b = m * 4;
        if (x < boxes[b] || x > boxes[b + 1] || y < boxes[b + 2] || y > boxes[b + 3]) continue;
        if (home[wide[m]].reach > to.reach && covered(x, y, items[wide[m]])) to = home[wide[m]];
      }
      if (to === wallOf) break;
    }
    if (to === g) continue;
    for (const i of g.list) { to.list.push(i); home[i] = to; }
    inner.splice(k, 1);
  }
  // Too many depths: drawings of nearly the same size share a sheet
  while (inner.length > most - 1) {
    let at = 0;
    let least = Infinity;
    for (let i = 0; i + 1 < inner.length; i++) {
      const gap = Math.log2(Math.max(inner[i + 1].reach, 1e-9) / Math.max(inner[i].reach, 1e-9));
      if (gap < least) { least = gap; at = i; }
    }
    inner[at + 1].list.push(...inner[at].list);
    inner.splice(at, 1);
  }
  const sheets = inner.map((g) => ({ reach: g.reach, items: g.list.sort((a, b) => a - b).map((i) => items[i]) }));
  const outer = [];
  for (let i = 0; i < items.length; i++) if (home[i] === wallOf) outer.push(items[i]);
  if (outer.length > 0) sheets.push({ reach: Infinity, items: outer });
  return sheets;
}

// Splits what lies on the wall by the zoom it was drawn at, one sheet per level, the outermost level first: the scene
// lets the ones the person has zoomed past dissolve. `top` is the level of the newest sheet, `count` how many there may be.
// What was painted over later stays below that. Returns [{ z, items }], z = the middle of the level.
export function splitByLevel(items, top, count) {
  const level = items.map((it) => Math.max(top - count + 1, Math.min(top, Math.floor(it.z))));
  const wide = []; // later strokes that hide something, further out than `top`
  for (let i = items.length - 1; i >= 0; i--) {
    const { box, w } = items[i];
    const x = (box.minx + box.maxx) / 2, y = (box.miny + box.maxy) / 2;
    for (const j of wide) {
      const b = items[j].box;
      if (level[j] < level[i] && x >= b.minx && x <= b.maxx && y >= b.miny && y <= b.maxy && covered(x, y, items[j])) level[i] = level[j];
    }
    if (w > 0 && level[i] < top) wide.push(i);
  }
  const out = [];
  for (let l = top - count + 1; l <= top; l++) {
    const list = items.filter((_, i) => level[i] === l);
    if (list.length > 0) out.push({ z: l + 0.5, items: list });
  }
  return out;
}

// The volume turns around the drawing in the middle of the screen, so that it closes to a body even when it
// was not drawn exactly there. `items` are seen from the middle; `near` is how far off it may be, `size` how
// big. Returns the middle of that drawing, or [0, 0].
export function middleDrawing(items, near, size) {
  const use = [];
  items.forEach(({ box }, i) => {
    const w = Math.max(box.maxx - box.minx, box.maxy - box.miny);
    if (w <= size && box.minx < size && box.maxx > -size && box.miny < size && box.maxy > -size) use.push(i);
  });
  let best = [0, 0];
  let least = near;
  for (const list of groupDrawings(items, use)) {
    const at = (k, pick) => list.reduce((v, i) => pick(v, items[i].box[k]), items[list[0]].box[k]);
    const x0 = at('minx', Math.min), x1 = at('maxx', Math.max), y0 = at('miny', Math.min), y1 = at('maxy', Math.max);
    const w = Math.max(x1 - x0, y1 - y0);
    if (w > size || w < size * 0.04) continue;
    const mid = [(x0 + x1) / 2, (y0 + y1) / 2];
    const gap = Math.hypot(...mid) - w * 0.1; // of two that are equally close the bigger one
    if (gap < least) { least = gap; best = mid; }
  }
  return best;
}

// Which point of space is in the middle of the volume when the canvases show (x, y). The same for every face,
// so that a 3D drawing stays where it is when the person turns to another one.
export function middleOf(name, x, y) {
  const { U, V } = getShape(name).faces[0];
  return [0, 1, 2].map((k) => U[k] * x + V[k] * y);
}

// Where a point of space is seen on a face. `anchor` = [x, y] is the place its drawing belongs to: there every face
// shows it exactly as the volume does, and the same X and Y on all of them.
export function castOffset(solid, face, anchor) {
  if (!anchor || (anchor[0] === 0 && anchor[1] === 0)) return [0, 0];
  const mid = middleOf(solid, ...anchor);
  const { U, V } = getShape(solid).faces[face];
  const dot = (a) => a[0] * mid[0] + a[1] * mid[1] + a[2] * mid[2];
  return [anchor[0] - dot(U), anchor[1] - dot(V)];
}

// The same place on the way from one view of the canvas to another: everything moves at an even pace.
export function glideView(a, b, t) {
  const z = lerp(a.z, b.z, t);
  const s0 = 2 ** a.z, s1 = 2 ** b.z;
  const k = Math.abs(a.z - b.z) < 1e-4 ? 1 - t : (1 / 2 ** z - 1 / s1) / (1 / s0 - 1 / s1);
  return { x: b.x + (a.x - b.x) * k, y: b.y + (a.y - b.y) * k, z };
}
