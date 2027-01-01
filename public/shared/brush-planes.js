// Where the 3D brush goes when the pointer moves. X, Y and Z are the directions of the face in front: along it, down
// it, and from it into the volume. The brush moves on a plane of two of them, or, drawing by free hand, on the plane that
// faces the person. Points are { x, y, d } of the view in canvas units: right, down, away from the eye.

import { matMulVec } from './solids.js';
import { frontFace, getShape } from './space-layout.js';

export const PLANES = Object.freeze(['free', 'xy', 'xz', 'yz']);
const EDGE_ON = 0.16; // seen more from the side than this, a tiny step of the pointer would be a huge one of the brush

// Ctrl swaps X for the direction that is missing, Shift swaps Y for it. On a plane that has no X (or no Y) to swap,
// the key leads to the third plane, so that both others are always one key away.
export function planeFor(e, plane) {
  if (e.shiftKey) return plane === 'xz' ? 'xy' : 'xz';
  if (e.ctrlKey || e.metaKey) return plane === 'yz' ? 'xy' : 'yz';
  return plane;
}

// X, Y and Z of the face in front, in space
export function axesOf(name, M) {
  const { U, V, n } = getShape(name).faces[frontFace(name, M)];
  return { x: U, y: V, z: n.map((v) => -v) };
}

// What a plane is square to, as the person sees it
export function normalOf(name, M, plane) {
  if (plane === 'free') return [0, 0, 1];
  const axes = axesOf(name, M);
  return matMulVec(M, plane === 'xy' ? axes.z : plane === 'xz' ? axes.y : axes.x);
}

// How deep the plane through `at` lies under a spot of the screen; null when it is seen from the side there.
export function depthUnder(l, N, at, sx, sy) {
  const x = (sx - l.cx) / l.k, y = (sy - l.cy) / l.k;
  const slope = N[2] + l.k * l.bend * (N[0] * x + N[1] * y);
  if (Math.abs(slope) < EDGE_ON || slope * N[2] < 0) return null;
  return (N[0] * (at.x - x) + N[1] * (at.y - y) + N[2] * at.d) / slope;
}

// A step (dx, dy) of the pointer on a plane seen from the side: along its edge as on the screen, across it into the
// depth, the way the plane leans. Seen exactly from the side, up and to the right go away from the person.
export function slideOn(l, N, from, dx, dy) {
  const flat = Math.hypot(N[0], N[1]) || 1;
  const nx = N[0] / flat, ny = N[1] / flat;
  const scale = (1 + from.d * l.k * l.bend) / l.k;
  const along = (nx * dy - ny * dx) * scale;
  const sign = Math.abs(N[2]) > 0.02 ? -Math.sign(N[2]) : Math.sign(nx - ny) || 1;
  const deeper = (sign * (nx * dx + ny * dy)) / l.k;
  return {
    x: from.x - ny * along - N[2] * nx * deeper,
    y: from.y + nx * along - N[2] * ny * deeper,
    d: from.d + flat * deeper,
  };
}
