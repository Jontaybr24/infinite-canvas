// The smallest form of a mark that still looks the same. Shared by browser and server (pure JS).
// Pixels are those of the zoom it was drawn at: q is an eighth of one.

import { encodePoints } from './codec.js';

export const ZOOM_STEPS = 32; // per octave
export const WIDTH_STEPS = 64; // per octave
const PRESSURE_STEP = 4; // of 255
const STEP = 2; // points sit on every second q: a quarter pixel
const MAX_WIDTH_PX = 400;
const EPS = 1e-6;

export const zoomStep = (q) => Math.round(-Math.log2(8 * q) * ZOOM_STEPS);
export const stepZoom = (k) => 2 ** (-k / ZOOM_STEPS) / 8;
export const widthStep = (width, q) => Math.min(
  Math.floor(Math.log2(MAX_WIDTH_PX) * WIDTH_STEPS), Math.round(Math.log2(width / (8 * q)) * WIDTH_STEPS));
export const stepWidth = (k, q) => 2 ** (k / WIDTH_STEPS) * 8 * q;
// The grid of the first point: a power of two, so that neighbors of other zooms fit on it as well
export const originGrid = (q) => 2 ** Math.floor(Math.log2(STEP * q) + EPS);
const leanPressure = (p255) => Math.min(255, Math.round(p255 / PRESSURE_STEP) * PRESSURE_STEP);

export function isLean({ width, opacity, ox, oy, q, points }) {
  const near = (v) => Math.abs(v - Math.round(v)) < EPS * Math.max(1, Math.abs(v) * 1e-6);
  const grid = originGrid(q);
  return near(-Math.log2(8 * q) * ZOOM_STEPS) && near(Math.log2(width / (8 * q)) * WIDTH_STEPS)
    && near(opacity * 100) && near(ox / grid) && near(oy / grid)
    && points[0].x === ox && points[0].y === oy
    && points.every((o) => Math.abs(o.p * 255 - leanPressure(o.p * 255)) < 0.01
      && Math.abs((o.x - ox) / q / STEP - Math.round((o.x - ox) / q / STEP)) < 0.01
      && Math.abs((o.y - oy) / q / STEP - Math.round((o.y - oy) / q / STEP)) < 0.01);
}

// Takes { brush, width, opacity, ox, oy, q, points } and returns the same with other numbers, and `pts`.
export function leanMark(mark) {
  if (isLean(mark)) return { ...mark, pts: encodePoints(mark.points, mark.ox, mark.oy, mark.q) };
  const q = stepZoom(zoomStep(mark.q));
  const grid = originGrid(q);
  const [first] = mark.points;
  const ox = Math.round(first.x / grid) * grid;
  const oy = Math.round(first.y / grid) * grid;
  const wide = widthStep(mark.width, q);
  const points = mark.points.map((o) => ({
    x: ox + Math.round((o.x - ox) / q / STEP) * STEP * q,
    y: oy + Math.round((o.y - oy) / q / STEP) * STEP * q,
    p: leanPressure(o.p * 255) / 255,
  }));
  return {
    ...mark, q, ox, oy, points,
    width: stepWidth(wide, q),
    opacity: Math.round(mark.opacity * 100) / 100,
    pts: encodePoints(points, ox, oy, q),
  };
}
