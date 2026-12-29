// Line family brushes: pen, fineliner, marker, highlighter, dashed, dotted.

import { forEachSmoothQuad, resamplePath, traceSmoothPath } from './rng.js';

function drawPen(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.fillStyle = style.color;
  ctx.strokeStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (pts.length === 1) {
    const r = Math.max(0.5, style.width * (0.35 + 0.35 * pts[0].p));
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (pts.length === 2) {
    const p = (pts[0].p + pts[1].p) * 0.5;
    ctx.lineWidth = Math.max(0.5, style.width * (0.65 + 0.55 * p));
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  forEachSmoothQuad(pts, (ax, ay, ap, cx, cy, cp, bx, by, bp) => {
    const p = (ap + 2 * cp + bp) * 0.25;
    ctx.lineWidth = Math.max(0.5, style.width * (0.65 + 0.55 * p));
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.quadraticCurveTo(cx, cy, bx, by);
    ctx.stroke();
  });
  ctx.restore();
}

function drawFineliner(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.max(0.5, style.width * 0.85);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

function drawMarker(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity * 0.82;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'bevel';
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

function drawHighlighter(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity * 0.32;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width * 1.15;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

function drawDashed(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const dash = Math.max(2, style.width * 2.4);
  const gap = Math.max(2, style.width * 1.8);
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash([dash, gap]);
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

function drawDotted(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.fillStyle = style.color;
  const r = Math.max(0.6, style.width * 0.5);
  const samples = resamplePath(pts, Math.max(1.5, style.width * 1.85));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    ctx.beginPath();
    ctx.arc(s.x, s.y, r * (0.8 + 0.35 * s.p), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export const LINE_BRUSHES = Object.freeze({
  pen: drawPen,
  fineliner: drawFineliner,
  marker: drawMarker,
  highlighter: drawHighlighter,
  dashed: drawDashed,
  dotted: drawDotted,
});
