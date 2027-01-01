// 3D brush strokes: a stroke is drawn on a plane that faced its artist. `view.r` is the way they looked
// (quaternion), `view.d` how far that plane lies from the center of the shape along that direction, and
// the optional `view.z` a depth per point for strokes that were pushed in or pulled out while drawing.
// All lengths are canvas units; the fly view counts in units of SPACE_UNIT of them.

import { decodeSteps, fromBase64 } from './codec.js';
import { quatNorm, quatToMat } from './solids.js';

export const SPACE_UNIT = 360;
const FAR = 2 ** 30;

export function cleanView(raw) {
  const r = raw && raw.r;
  if (!Array.isArray(r) || r.length !== 4 || !r.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  if (Math.abs(Math.hypot(...r) - 1) > 1e-3) return null;
  if (typeof raw.d !== 'number' || !Number.isFinite(raw.d) || Math.abs(raw.d) > FAR) return null;
  const view = { r: quatNorm(r).map((v) => Number(v.toFixed(10))), d: raw.d };
  if (raw.z !== undefined && raw.z !== null) {
    if (typeof raw.z !== 'string' || raw.z.length === 0) return null;
    view.z = raw.z;
  }
  return view;
}

// Rows of the matrix: right, down and forward as the artist saw them.
export const viewBasis = (view) => quatToMat(view.r);

export function readDepths(view, q, count) {
  if (!view.z) return null;
  const depths = decodeSteps(fromBase64(view.z), q, count);
  for (const v of depths) if (!(Math.abs(v) <= FAR)) throw new Error('Depth out of bounds');
  return depths;
}

export function planeToSpace(M, x, y, depth) {
  return [
    M[0] * x + M[3] * y + M[6] * depth,
    M[1] * x + M[4] * y + M[7] * depth,
    M[2] * x + M[5] * y + M[8] * depth,
  ];
}

export function spaceToPlane(M, p) {
  return [
    M[0] * p[0] + M[1] * p[1] + M[2] * p[2],
    M[3] * p[0] + M[4] * p[1] + M[5] * p[2],
    M[6] * p[0] + M[7] * p[1] + M[8] * p[2],
  ];
}

// Every point of a stroke in space, plus the ball around them.
export function placeInSpace(points, view, depths) {
  const M = viewBasis(view);
  const n = points.length;
  const out = new Float64Array(n * 3);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p = planeToSpace(M, points[i].x, points[i].y, view.d + (depths ? depths[i] : 0));
    for (let k = 0; k < 3; k++) {
      out[i * 3 + k] = p[k];
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  }
  const center = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
  let radius = 0;
  for (let i = 0; i < n * 3; i += 3) {
    radius = Math.max(radius, Math.hypot(out[i] - center[0], out[i + 1] - center[1], out[i + 2] - center[2]));
  }
  return { xyz: out, center, radius };
}

// How far apart two viewing directions are, turned head included (0 = same, 1 = 90 degrees or more).
export function viewDifference(a, b) {
  const A = viewBasis(a);
  const B = viewBasis(b);
  const forward = A[6] * B[6] + A[7] * B[7] + A[8] * B[8];
  const up = A[3] * B[3] + A[4] * B[4] + A[5] * B[5];
  return 1 - Math.max(0, Math.min(forward, up));
}

export function viewToQuery(solid, view, { x, y, z, eye }) {
  const v = [...view.r.map((n) => Number(n.toFixed(5))), Number(view.d.toPrecision(9))].join('_');
  return `?s=${solid}&x=${x}&y=${y}&z=${z}&v=${v}${eye ? `&e=${eye.map((n) => Number(n.toFixed(5))).join('_')}` : ''}`;
}

export function viewFromQuery(search) {
  const raw = new URLSearchParams(search || '').get('v');
  const n = raw ? raw.split('_').map(Number) : [];
  return n.length === 5 ? cleanView({ r: n.slice(0, 4), d: n[4] }) : null;
}

// ---- links to the open volume ----
// Either a turn (&r=), with X, Y in the middle of all walls, or the view of a drawing in the air (&v=). In Fly also where the
// eye is (&e=, see volume-fly.js).

export function turnFromQuery(search) {
  const raw = new URLSearchParams(search || '').get('r');
  const n = raw ? raw.split('_').map(Number) : [];
  return n.length === 4 && n.every(Number.isFinite) && Math.abs(Math.hypot(...n) - 1) < 1e-3 ? quatNorm(n) : null;
}

function eyeFromQuery(search) {
  const raw = new URLSearchParams(search || '').get('e');
  const n = raw ? raw.split('_').map(Number) : [];
  return n.length === 3 && n.every(Number.isFinite) && Math.hypot(...n) <= 4.01 ? { eye: n } : {};
}

// What a page has to open for a link, or null when it is only a place on a flat canvas
export function openViewFromQuery(search, solid, at) {
  if (!at) return null;
  const view = viewFromQuery(search);
  if (view) return { solid, view, ...at, ...eyeFromQuery(search) };
  const turn = turnFromQuery(search);
  return turn && { solid, turn, ...at, ...eyeFromQuery(search) };
}
