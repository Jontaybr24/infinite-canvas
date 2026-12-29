// Brush registry combining pure metadata with family draw implementations.

import { BRUSH_FAMILIES, BRUSH_META } from './meta.js';
import { LINE_BRUSHES } from './line.js';
import { PRESSURE_BRUSHES } from './pressure.js';
import { DRY_BRUSHES } from './dry.js';
import { WET_BRUSHES } from './wet.js';
import { AIR_BRUSHES } from './air.js';
import { makeRng, traceSmoothPath } from './rng.js';

const DRAWERS = {
  ...LINE_BRUSHES,
  ...PRESSURE_BRUSHES,
  ...DRY_BRUSHES,
  ...WET_BRUSHES,
  ...AIR_BRUSHES,
};

export const BRUSHES = Object.freeze(
  BRUSH_META.map((meta) => {
    const draw = DRAWERS[meta.id];
    if (!draw) throw new Error(`Missing brush implementation: ${meta.id}`);
    return Object.freeze({ ...meta, draw });
  }),
);

export const BRUSH_MAP = Object.freeze(
  Object.fromEntries(BRUSHES.map((b) => [b.id, b])),
);

export { BRUSH_FAMILIES, makeRng };

export function getBrush(id) {
  return BRUSH_MAP[id] || BRUSH_MAP.pen;
}

export function drawStrokeToCtx(ctx, pts, style, brushId, seed, clip = null) {
  if (!pts || pts.length === 0) return;
  if (style.width < 1.5) {
    ctx.save();
    ctx.globalAlpha = style.opacity;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(0.6, style.width);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceSmoothPath(ctx, pts);
    ctx.stroke();
    ctx.restore();
    return;
  }
  const brush = getBrush(brushId);
  brush.draw(ctx, pts, style, makeRng(seed >>> 0), clip);
}
