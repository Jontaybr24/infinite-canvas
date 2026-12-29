// Pressure / speed brushes: ink-brush, calligraphy, quill, ribbon.

import { flattenSmoothPath, resamplePath } from './rng.js';

function drawInkBrush(ctx, pts, style, rng) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.fillStyle = style.color;
  const step = Math.max(0.8, style.width * 0.16);
  const samples = resamplePath(pts, step);
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const edgeTaper = n > 4 ? Math.min(1, i / 3, (n - 1 - i) / 3) : 1;
    const r = Math.max(0.4, style.width * (0.18 + 0.72 * s.p) * (0.45 + 0.55 * edgeTaper));
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();
    // Subtle bristle edge wisps at low pressure
    if (s.p < 0.45 && rng() < 0.35) {
      const off = (rng() - 0.5) * r * 1.4;
      const nx = -Math.sin(s.angle);
      const ny = Math.cos(s.angle);
      ctx.beginPath();
      ctx.arc(s.x + nx * off, s.y + ny * off, r * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawCalligraphy(ctx, pts, style) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.fillStyle = style.color;
  const nibAngle = -Math.PI / 4; // 45-degree broad nib
  const step = Math.max(0.6, style.width * 0.12);
  const samples = resamplePath(pts, step);
  const rx = Math.max(0.8, style.width * 0.62);
  const ry = Math.max(0.35, style.width * 0.14);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const scale = 0.6 + 0.5 * s.p;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(nibAngle);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx * scale, ry * scale, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

function drawQuill(ctx, pts, style, rng) {
  ctx.save();
  ctx.globalAlpha = style.opacity;
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, Math.max(0.4, style.width * 0.3), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Sharp hairline-to-swell contrast based on pressure and stroke direction
  const smooth = flattenSmoothPath(pts);
  for (let i = 1; i < smooth.length; i++) {
    const a = smooth[i - 1];
    const b = smooth[i];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const downstroke = Math.abs(Math.sin(ang));
    const p = (a.p + b.p) * 0.5;
    const w = Math.max(0.35, style.width * (0.12 + 0.85 * p * (0.4 + 0.6 * downstroke)));
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // Occasional split-nib hairline
    if (p > 0.72 && rng() < 0.25) {
      const nx = -Math.sin(ang) * w * 0.45;
      const ny = Math.cos(ang) * w * 0.45;
      ctx.lineWidth = Math.max(0.3, w * 0.18);
      ctx.beginPath();
      ctx.moveTo(a.x + nx, a.y + ny);
      ctx.lineTo(b.x + nx, b.y + ny);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawRibbon(ctx, pts, style) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(0.8, style.width * 0.14);
  const samples = resamplePath(pts, step);
  if (samples.length === 1) {
    ctx.globalAlpha = style.opacity * 0.85;
    ctx.fillRect(samples[0].x - style.width * 0.5, samples[0].y - style.width * 0.15, style.width, style.width * 0.3);
    ctx.restore();
    return;
  }
  const tilt = 0.55;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    const halfA = style.width * (0.35 + 0.4 * a.p);
    const halfB = style.width * (0.35 + 0.4 * b.p);
    const nxA = Math.cos(a.angle + tilt) * halfA;
    const nyA = Math.sin(a.angle + tilt) * halfA;
    const nxB = Math.cos(b.angle + tilt) * halfB;
    const nyB = Math.sin(b.angle + tilt) * halfB;
    ctx.globalAlpha = style.opacity * (0.65 + 0.3 * Math.abs(Math.sin(b.angle)));
    ctx.beginPath();
    ctx.moveTo(a.x - nxA, a.y - nyA);
    ctx.lineTo(a.x + nxA, a.y + nyA);
    ctx.lineTo(b.x + nxB, b.y + nyB);
    ctx.lineTo(b.x - nxB, b.y - nyB);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export const PRESSURE_BRUSHES = Object.freeze({
  'ink-brush': drawInkBrush,
  calligraphy: drawCalligraphy,
  quill: drawQuill,
  ribbon: drawRibbon,
});
