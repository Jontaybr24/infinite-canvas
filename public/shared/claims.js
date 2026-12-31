// A claimed space: the same part of every face of one shape, and the body between them. `claim` is
// { solid, x, y, r }: around X, Y, with `r` the inner radius of its share of a face in canvas units. On a cube
// that is one square on all six faces, which close to a cube of their own; other shapes get their own form.
// Used by the page and by the server, so both agree on what lies inside.

import { BRUSH_META_MAP } from './brushes/meta.js';
import { landingMatrix } from './solids.js';
import { FACE_UNIT, bodyOf, getShape } from './space-layout.js';
import { silhouette } from './shape-bounds.js';

export const CLAIM_SIZES = Object.freeze([64, 128, 256, 512, 1024]);
export const OPEN_CENTER = 2 * FACE_UNIT; // this far around 0, 0 stays free for everybody
export const MAX_COLORS = 4;
export const ANGLES = Object.freeze([0, 45, 90, 135, 180, 225, 270, 315]);

// How far the paint of a line reaches to each side; in 3D never less than its width
export const padOf = ({ brush, width }) => width * (BRUSH_META_MAP[brush]?.reach ?? 0.8);
export const padIn3D = (mark) => Math.max(mark.width, padOf(mark));

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The point of space in the middle of the volume at X, Y (as volume-math.js: the first face says which)
export function middleAt(solid, x, y) {
  const { U, V } = getShape(solid).faces[0];
  return [0, 1, 2].map((k) => U[k] * x + V[k] * y);
}

// Corners of the claim on one face: [[x, y], ...]
export const claimPoly = (claim, face = 0) => getShape(claim.solid).faces[face].poly.map(([u, v]) => [claim.x + u * claim.r, claim.y + v * claim.r]);

export function claimBox(claim, face = null) {
  const box = { minx: Infinity, maxx: -Infinity, miny: Infinity, maxy: -Infinity };
  const faces = face === null ? getShape(claim.solid).faces.map((f) => f.index) : [face];
  for (const f of faces) {
    for (const [x, y] of claimPoly(claim, f)) {
      box.minx = Math.min(box.minx, x); box.maxx = Math.max(box.maxx, x);
      box.miny = Math.min(box.miny, y); box.maxy = Math.max(box.maxy, y);
    }
  }
  return box;
}

// The same, worked out once for every claim
const boxes = new WeakMap();
export function boxOf(claim) {
  if (!boxes.has(claim)) boxes.set(claim, claimBox(claim));
  return boxes.get(claim);
}
export const boxesMeet = (a, b) => a.minx <= b.maxx && a.maxx >= b.minx && a.miny <= b.maxy && a.maxy >= b.miny;

// ---- lines and polygons ----

const segDist2 = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return (ax + t * dx - px) ** 2 + (ay + t * dy - py) ** 2;
};
const side = (ax, ay, bx, by, px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
function crosses(a, b, c, d) {
  const p = side(a[0], a[1], b[0], b[1], c[0], c[1]), q = side(a[0], a[1], b[0], b[1], d[0], d[1]);
  const r = side(c[0], c[1], d[0], d[1], a[0], a[1]), s = side(c[0], c[1], d[0], d[1], b[0], b[1]);
  return ((p > 0) !== (q > 0)) && ((r > 0) !== (s > 0));
}
export function insidePoly(x, y, poly) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const s = side(ax, ay, bx, by, x, y);
    if (s !== 0 && sign !== 0 && (s > 0) !== (sign > 0)) return false;
    if (s !== 0) sign = s;
  }
  return true;
}

// Does a line of points { x, y }, `pad` wide to each side, touch the polygon?
export function lineTouches(pts, pad, poly) {
  const pad2 = pad * pad;
  const box = poly.reduce((b, [x, y]) => [Math.min(b[0], x), Math.max(b[1], x), Math.min(b[2], y), Math.max(b[3], y)], [Infinity, -Infinity, Infinity, -Infinity]);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[Math.min(i + 1, pts.length - 1)];
    if (Math.max(a.x, b.x) + pad < box[0] || Math.min(a.x, b.x) - pad > box[1] || Math.max(a.y, b.y) + pad < box[2] || Math.min(a.y, b.y) - pad > box[3]) continue;
    if (insidePoly(a.x, a.y, poly)) return true;
    for (let k = 0; k < poly.length; k++) {
      const c = poly[k], d = poly[(k + 1) % poly.length];
      if (crosses([a.x, a.y], [b.x, b.y], c, d)) return true;
      if (pad > 0 && Math.min(segDist2(c[0], c[1], a.x, a.y, b.x, b.y), segDist2(a.x, a.y, c[0], c[1], d[0], d[1]), segDist2(b.x, b.y, c[0], c[1], d[0], d[1])) < pad2) return true;
    }
  }
  return false;
}

// Two convex polygons share more than an edge
function polysOverlap(a, b) {
  for (const [p, q] of [[a, b], [b, a]]) {
    for (let i = 0; i < p.length; i++) {
      const nx = p[(i + 1) % p.length][1] - p[i][1], ny = p[i][0] - p[(i + 1) % p.length][0];
      const span = (poly) => poly.reduce(([lo, hi], [x, y]) => { const d = x * nx + y * ny; return [Math.min(lo, d), Math.max(hi, d)]; }, [Infinity, -Infinity]);
      const [a0, a1] = span(p), [b0, b1] = span(q);
      if (Math.min(a1, b1) - Math.max(a0, b0) <= Math.hypot(nx, ny) ** 2 * 1e-6) return false;
    }
  }
  return true;
}

// The outline of the body between the faces, looked at through the first one. Two bodies whose outlines are
// apart are apart themselves, because all of them have their middle in the same plane.
const outlines = new Map();
function outlineOf(solid) {
  if (!outlines.has(solid)) outlines.set(solid, silhouette(bodyOf(solid).name, landingMatrix(getShape(solid).faces[0])));
  return outlines.get(solid);
}
const bodyPoly = (c) => outlineOf(c.solid).map(([u, v]) => [c.x + u * c.r, c.y + v * c.r]);

// The corner of all faces and of the outline that is furthest from the middle, in inner radii
const reaches = new Map();
function reachOut(solid) {
  if (!reaches.has(solid)) reaches.set(solid, Math.max(...[outlineOf(solid), ...getShape(solid).faces.map((f) => f.poly)].flat().map(([u, v]) => Math.hypot(u, v))));
  return reaches.get(solid);
}

export function claimsOverlap(a, b) {
  if (a.solid !== b.solid) return false;
  const far = Math.hypot(a.x - b.x, a.y - b.y); // nearly always this is enough
  if (far >= (a.r + b.r) * reachOut(a.solid)) return false;
  if (far < (a.r + b.r) * 0.999) return true;
  if (polysOverlap(bodyPoly(a), bodyPoly(b))) return true;
  return getShape(a.solid).faces.some((f) => polysOverlap(claimPoly(a, f.index), claimPoly(b, f.index)));
}

export function reachesCenter(claim) {
  const far = Math.hypot(claim.x, claim.y);
  if (far < OPEN_CENTER) return true;
  if (far > OPEN_CENTER + claim.r * reachOut(claim.solid)) return false;
  const none = [{ x: 0, y: 0 }];
  return lineTouches(none, OPEN_CENTER, bodyPoly(claim)) || getShape(claim.solid).faces.some((f) => lineTouches(none, OPEN_CENTER, claimPoly(claim, f.index)));
}

// ---- 3D marks ----

// Is a ball around a point of space outside the body of the claim (-1), all inside it (1), or neither (0)?
export function ballInBody(center, radius, claim) {
  const body = bodyOf(claim.solid);
  const mid = middleAt(claim.solid, claim.x, claim.y);
  const at = [center[0] - mid[0], center[1] - mid[1], center[2] - mid[2]];
  const wall = body.centerDist * claim.r;
  if (Math.hypot(...at) - radius > body.radius * claim.r) return -1;
  let deep = -Infinity;
  for (const { n } of body.faces) deep = Math.max(deep, dot(n, at) - wall);
  return deep > radius ? -1 : deep < -radius ? 1 : 0;
}

// The claims whose bodies a 3D mark touches. `seen` = { anchor, faces }: a mark that belongs to another X, Y than the
// claim lies in another place of it for every face in front (shiftOf in volume-look.js), and one of these is enough.
export function claimsAround(claims, xyz, pad, seen = null) {
  if (claims.length === 0) return claims;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xyz.length; i++) { const k = i % 3; if (xyz[i] < lo[k]) lo[k] = xyz[i]; if (xyz[i] > hi[k]) hi[k] = xyz[i]; }
  const center = lo.map((v, k) => (v + hi[k]) / 2);
  const radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + pad;
  const touches = (c, off) => {
    const where = ballInBody(center.map((v, k) => v + off[k]), radius, c);
    return where > 0 || (where === 0 && touchesBody(xyz, pad, c, off));
  };
  return claims.filter((c) => (seen ? seen.faces.some((f) => touches(c, offsetFor(c, f, seen.anchor))) : touches(c, [0, 0, 0])));
}

function offsetFor(c, face, anchor) {
  const dx = (anchor ? anchor[0] : 0) - c.x, dy = (anchor ? anchor[1] : 0) - c.y;
  const { U, V } = getShape(c.solid).faces[face];
  return middleAt(c.solid, dx, dy).map((v, k) => U[k] * dx + V[k] * dy - v);
}
export const everyFace = (solid) => getShape(solid).faces.map((f) => f.index);

// Do points of space [x, y, z, x, y, z, ...], moved by `off`, with `pad` around them touch the body of the claim?
export function touchesBody(xyz, pad, claim, off = [0, 0, 0]) {
  const body = bodyOf(claim.solid);
  const wall = body.centerDist * claim.r + pad;
  const mid = middleAt(claim.solid, claim.x, claim.y).map((v, k) => v - off[k]);
  const at = (i) => [xyz[i] - mid[0], xyz[i + 1] - mid[1], xyz[i + 2] - mid[2]];
  let a = at(0);
  for (let i = 0; i < xyz.length; i += 3) {
    const b = i + 3 < xyz.length ? at(i + 3) : a;
    let from = 0;
    let to = 1;
    for (const { n } of body.faces) {
      const p = wall - dot(n, a), q = wall - dot(n, b);
      if (p < 0 && q < 0) { to = -1; break; }
      if (p < 0) from = Math.max(from, p / (p - q)); else if (q < 0) to = Math.min(to, p / (p - q));
    }
    if (from <= to) return true;
    a = b;
  }
  return false;
}

// Where a point of space is seen on a face. `anchor` = [x, y] is the place its drawing belongs to: there every face
// shows it exactly as the volume does, and the same X and Y on all of them.
export function castOffset(solid, face, anchor) {
  if (!anchor || (anchor[0] === 0 && anchor[1] === 0)) return [0, 0];
  const mid = middleAt(solid, ...anchor);
  const { U, V } = getShape(solid).faces[face];
  return [anchor[0] - dot(U, mid), anchor[1] - dot(V, mid)];
}

// ---- background ----

const HEX = /^#[0-9a-f]{6}$/;
// { type: 'color' | 'linear' | 'radial', colors: ['#rrggbb', ...], angle }, null for none, undefined when it is wrong
export function cleanBackground(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.colors) || !raw.colors.every((c) => typeof c === 'string' && HEX.test(c.toLowerCase()))) return undefined;
  const colors = raw.colors.map((c) => c.toLowerCase());
  if (raw.type === 'color') return colors.length === 1 ? { type: 'color', colors } : undefined;
  if (colors.length < 2 || colors.length > MAX_COLORS) return undefined;
  if (raw.type === 'radial') return { type: 'radial', colors };
  if (raw.type === 'linear' && ANGLES.includes(raw.angle)) return { type: 'linear', colors, angle: raw.angle };
  return undefined;
}

export function cleanPlace(raw) {
  const { solid, x, y, r } = raw || {};
  if (typeof solid !== 'string' || getShape(solid).name !== solid || !CLAIM_SIZES.includes(r)) return null;
  if (!Number.isInteger(x) || !Number.isInteger(y) || Math.max(Math.abs(x), Math.abs(y)) > 2 ** 29) return null;
  return { solid, x, y, r };
}

// How far a background reaches from the middle, in inner radii: along its direction, or all around
export const cornerDist = (solid) => Math.max(...getShape(solid).faces[0].poly.map(([u, v]) => Math.hypot(u, v)));
export function gradientEnd(bg, corner) {
  const a = ((bg.angle ?? 0) * Math.PI) / 180;
  const far = (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a))) * corner * Math.SQRT1_2;
  return [Math.cos(a) * far, Math.sin(a) * far];
}

// The color of a background at (u, v), measured from the middle in inner radii, as [r, g, b]
export function backgroundColorAt(bg, u, v, corner = Math.SQRT2) {
  const list = bg.colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  if (list.length === 1) return list[0];
  const [ex, ey] = gradientEnd(bg, corner);
  const t = bg.type === 'radial' ? Math.hypot(u, v) / corner : ((u * ex + v * ey) / (ex * ex + ey * ey) + 1) / 2;
  const at = Math.max(0, Math.min(1, t)) * (list.length - 1);
  const i = Math.min(list.length - 2, Math.floor(at));
  return list[i].map((c, k) => c + (list[i + 1][k] - c) * (at - i));
}
