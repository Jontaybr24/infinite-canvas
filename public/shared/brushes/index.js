// Brush registry combining pure metadata with family draw implementations.

import { BRUSH_FAMILIES, BRUSH_META } from './meta.js';
import { LINE_BRUSHES } from './line.js';
import { makeRng } from './rng.js';

const DRAWERS = {
  ...LINE_BRUSHES,
};

export const BRUSHES = Object.freeze(
  BRUSH_META.map((meta) => Object.freeze({
    ...meta,
    draw: DRAWERS[meta.id] || LINE_BRUSHES.pen,
  })),
);

export const BRUSH_MAP = Object.freeze(
  Object.fromEntries(BRUSHES.map((b) => [b.id, b])),
);

export { BRUSH_FAMILIES, makeRng };

export function getBrush(id) {
  return BRUSH_MAP[id] || BRUSH_MAP.pen;
}

export function drawStrokeToCtx(ctx, pts, style, brushId, seed) {
  if (!pts || pts.length === 0) return;
  if (style.width < 1.5) {
    ctx.save();
    ctx.globalAlpha = style.opacity;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = Math.max(0.6, style.width);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) {
      ctx.lineTo(pts[0].x + 0.5, pts[0].y + 0.5);
    } else {
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  const brush = getBrush(brushId);
  brush.draw(ctx, pts, style, makeRng(seed >>> 0));
}
