// A mark the way it is kept for good: its shape stays exactly as drawn, all around it gets round numbers.
// Shared by browser and server (pure JS). Pixels are those of the zoom it was drawn at: q is an eighth of one.

import { encodePoints } from './codec.js';

export const WIDTH_STEPS = 64; // per octave
export const PRESSURE_STEP = 2; // of 255
const MAX_WIDTH_PX = 400;

export const widthStep = (width, q) => Math.min(
  Math.floor(Math.log2(MAX_WIDTH_PX) * WIDTH_STEPS), Math.round(Math.log2(width / (8 * q)) * WIDTH_STEPS));
export const stepWidth = (k, q) => 2 ** (k / WIDTH_STEPS) * 8 * q;
// The grid of the first point, at most an eighth of a pixel: a power of two, so that marks of all zooms fit on it
export const originGrid = (q) => 2 ** Math.floor(Math.log2(q) + 1e-6);
const roundPressure = (p) => Math.min(255, Math.round(p * 255 / PRESSURE_STEP) * PRESSURE_STEP) / 255;

// Takes { width, opacity, ox, oy, q, points } and returns the same with other numbers, and `pts`.
// Twice makes no difference. The mark as a whole moves by less than a tenth of a pixel, none of its points alone.
export function leanMark(mark) {
  const { q } = mark;
  const grid = originGrid(q);
  const [first] = mark.points;
  const ox = Math.round(first.x / grid) * grid;
  const oy = Math.round(first.y / grid) * grid;
  const points = mark.points.map((o) => ({
    x: ox + Math.round((o.x - first.x) / q) * q, y: oy + Math.round((o.y - first.y) / q) * q, p: roundPressure(o.p),
  }));
  return {
    ...mark, ox, oy, points,
    width: stepWidth(widthStep(mark.width, q), q),
    opacity: Math.round(mark.opacity * 100) / 100,
    pts: encodePoints(points, ox, oy, q),
  };
}
