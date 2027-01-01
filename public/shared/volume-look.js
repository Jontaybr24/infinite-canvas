// How the open volume is seen. In Free the eye stands in front of the volume, so what is far is small; the more
// it closes to one face, the flatter the view gets, and a face square in front is exactly its flat canvas.
//
// A look `l` = { name, M, k, wall, cx, cy, bend, open, pivot, mid, frame, shift, near }: `k` pixels per canvas unit in the middle, `wall`
// pixels from the middle to a wall, (cx, cy) the middle on the screen, `bend` = 1 / the distance of the eye in
// pixels (0 = straight on). Points of the view are pixels around the middle: right, down, away from the eye.
// In Fly (volume-fly.js) the volume is somewhere else: `shift` is where its middle is in the view, and `mid` is the point of
// space that lies in the middle of the view instead. `near` < 1: the eye is closer to it than in Free.

import { matMulVec } from './solids.js';
import { bodyOf, getShape } from './space-layout.js';
import { middleOf } from './volume-math.js';

const EYE = 1.9; // how far away the eye is, in radii of the shape
const NEAREST = 0.06; // closer to the eye than this part of its distance nothing is looked up
export const STRAIGHT = 65536; // stands for "infinitely far away"

export const bendAt = (name, wall, open) => open / (EYE * bodyOf(name).radius * wall);

// Middle and directions of a wall as the eye sees them. `d` is how deep: 1 = the wall, 0 = through the middle.
export function planeOf(l, face, d = 1) {
  const c = matMulVec(l.M, face.c);
  return { C: c.map((v, i) => v * l.wall * d + (l.shift ? l.shift[i] : 0)), U: matMulVec(l.M, face.U), V: matMulVec(l.M, face.V) };
}

// Point of the view -> [x, y, w]. Things are drawn 1 / w as big there; w <= 0 is behind the eye.
export function toScreen(l, [x, y, z]) {
  const w = 1 + z * l.bend;
  return [l.cx + x / w, l.cy + y / w, w];
}
// Corners of a flat piece of the view on the screen, without what is behind the eye
export function onScreen(l, pts) {
  const w = (p) => 1 + p[2] * l.bend - NEAREST;
  return pts.flatMap((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const a = w(p), b = w(q);
    const list = a >= 0 ? [p] : [];
    if ((a >= 0) !== (b >= 0)) list.push(p.map((v, k) => v + ((q[k] - v) * a) / (a - b)));
    return list;
  }).map((p) => toScreen(l, p));
}
export const onPlane = ({ C, U, V }, a, b) => [0, 1, 2].map((i) => C[i] + U[i] * a + V[i] * b);

// Which point (a, b) of a plane, in pixels from its middle, lies under a spot of the screen? null when none does.
export function underSpot(l, plane, sx, sy) {
  const { C, U, V } = plane;
  const x = sx - l.cx, y = sy - l.cy;
  const u0 = U[0] - x * l.bend * U[2], v0 = V[0] - x * l.bend * V[2], r0 = x * (1 + C[2] * l.bend) - C[0];
  const u1 = U[1] - y * l.bend * U[2], v1 = V[1] - y * l.bend * V[2], r1 = y * (1 + C[2] * l.bend) - C[1];
  const det = u0 * v1 - v0 * u1;
  if (Math.abs(det) < 0.03) return null; // seen from the side
  const a = (r0 * v1 - r1 * v0) / det, b = (u0 * r1 - u1 * r0) / det;
  return 1 + (C[2] + U[2] * a + V[2] * b) * l.bend > NEAREST ? [a, b] : null;
}

// Does the eye see the wall from outside (> 0) or from inside the volume (< 0)? 1 = square in front.
export function facingOf(l, face) {
  const n = matMulVec(l.M, face.n), { C } = planeOf(l, face);
  const e = C.map((v, i) => (i === 2 ? -1 : 0) - v * l.bend);
  const off = n[0] * e[0] + n[1] * e[1] + n[2] * e[2], far = Math.hypot(...e);
  // Close to a wall its middle may be far to the side, and still the wall is right in front
  if (l.near < 1) return off / Math.max(1e-9, Math.hypot(off, Math.sqrt(Math.max(0, far * far - off * off)) * l.near));
  return off / far;
}

// A small piece of a wall around (a, b), as if it were flat on the screen: x = at.x + s * at.ux + t * at.vx
export function pieceAt(l, plane, a, b) {
  const [x, y, w] = toScreen(l, onPlane(plane, a, b));
  const along = (D) => [(D[0] - (x - l.cx) * l.bend * D[2]) / w, (D[1] - (y - l.cy) * l.bend * D[2]) / w];
  const [ux, uy] = along(plane.U), [vx, vy] = along(plane.V);
  return { x, y, ux, uy, vx, vy };
}

// ---- 3D drawings ----
// Every 3D drawing belongs to a place [X, Y] of the canvases. Around it the drawing is one body in the middle of
// all walls; from anywhere else it is seen beside the drawings of the wall in front, where a flat face shows it too.

export const frameOfFace = (name, face) => { const { U, V } = getShape(name).faces[face]; return [...U, ...V]; };

// What to add to a point of space, seen from the volume in the middle `l.mid`, for a drawing that belongs to `anchor`
export function shiftOf(l, anchor) {
  const dx = (anchor ? anchor[0] : 0) - l.pivot.x, dy = (anchor ? anchor[1] : 0) - l.pivot.y;
  const raw = middleOf(l.name, dx, dy);
  return [0, 1, 2].map((i) => l.frame[i] * dx + l.frame[3 + i] * dy - raw[i]);
}

// The camera of space-paint.js for this look; `unit` canvas units are one unit of the drawings.
export function cameraOf(l, unit, vw, vh) {
  const k = l.k * unit; // pixels per unit in the middle
  const camDist = l.bend * k > 1 / STRAIGHT ? 1 / (l.bend * k) : STRAIGHT;
  return {
    M: l.M, pos: l.mid.map((v, i) => v / unit - l.M[6 + i] * camDist), near: camDist * NEAREST, camDist, fLen: k * camDist, halfW: l.cx, halfH: l.cy, vw, vh,
  };
}
