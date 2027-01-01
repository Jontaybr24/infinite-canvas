// A space is a small shape that lies on a face of a canvas, or inside another space, with canvases of its own.
// `space` is { solid, face, x, y, z }: around X, Y of that face, `z` the zoom at which its front face is SPACE_PX
// pixels wide. Used by the page and by the server, so both agree on what is in its way.

import { FACE_UNIT, SHAPES, bodyOf } from './space-layout.js';
import { faceCount } from './solids.js';

export const SPACE_PX = 256;
export const SPACE_Z_MIN = 0;
export const SPACE_Z_MAX = 12;
export const MAX_DEPTH = 5; // spaces inside each other
export const BACKGROUND_STEPS = 3; // paint drawn so much further out lies under everything here
export const OPEN_CENTER = 2 * FACE_UNIT; // this far around 0, 0 the big canvas belongs to everybody
const FAR = 2 ** 29;

// Half the width of its front face, in units of the canvas it lies on
export const radiusAt = (z) => SPACE_PX / 2 / 2 ** z;
// However it is turned, a space stays inside this circle
export const footOf = ({ solid, z }) => radiusAt(z) * (solid === 'flat' ? Math.SQRT2 : bodyOf(solid).radius);

export const MOST_FOOT = Math.max(...SHAPES.map((solid) => footOf({ solid, z: SPACE_Z_MIN })));

export const boxAround = (space, pad = 0) => {
  const r = footOf(space) + pad;
  return { minx: space.x - r, maxx: space.x + r, miny: space.y - r, maxy: space.y + r };
};

// Was a mark with this `q` (1 / 8 of a pixel where it was drawn) made so far out that it is only background here?
export const isBehind = (q, z) => q > 2 ** (BACKGROUND_STEPS - z) / 8 * 1.0001;

// Does a line of points { x, y }, `pad` wide to each side, come into the circle of the space?
export function touchesSpace(points, pad, space) {
  const r = footOf(space) + pad;
  const box = boxAround(space);
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[Math.min(i + 1, points.length - 1)];
    if (Math.max(a.x, b.x) + pad < box.minx || Math.min(a.x, b.x) - pad > box.maxx || Math.max(a.y, b.y) + pad < box.miny || Math.min(a.y, b.y) - pad > box.maxy) continue;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((space.x - a.x) * dx + (space.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a.x + t * dx - space.x, a.y + t * dy - space.y) < r) return true;
  }
  return false;
}

export const spacesOverlap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < footOf(a) + footOf(b);
export const reachesMiddle = (space) => Math.hypot(space.x, space.y) < OPEN_CENTER + footOf(space);

// A place somebody asks for, or null. `on` is the shape it lies on.
export function cleanSpot(raw) {
  const { solid, x, y, z } = raw || {};
  const on = raw?.on || 'flat', face = raw?.face ?? 0;
  if (!SHAPES.includes(solid) || !SHAPES.includes(on) || ![x, y, z].every(Number.isFinite)) return null;
  if (!Number.isInteger(face) || face < 0 || face >= (on === 'flat' ? 1 : faceCount(on))) return null;
  if (z < SPACE_Z_MIN || z > SPACE_Z_MAX || Math.max(Math.abs(x), Math.abs(y)) > FAR) return null;
  const grid = 64 * 2 ** Math.ceil(z); // a 64th of a pixel, so that it can be written down
  return { solid, on, face, x: Math.round(x * grid) / grid, y: Math.round(y * grid) / grid, z: Math.round(z * 1000) / 1000 };
}

// Inside, the front face reaches FACE_UNIT to each side of 0, 0. With these two a zoom goes through without a jump.
const scaleOf = (space) => FACE_UNIT / radiusAt(space.z);
export function goInside({ x, y, z }, space) {
  const s = scaleOf(space);
  return { x: (x - space.x) * s, y: (y - space.y) * s, z: z - Math.log2(s) };
}
export function goOutside({ x, y, z }, space) {
  const s = scaleOf(space);
  return { x: space.x + x / s, y: space.y + y / s, z: z + Math.log2(s) };
}
