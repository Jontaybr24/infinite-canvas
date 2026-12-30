// Air and effect brushes: spray, neon, stipple, stars.

import { COS_LUT, SIN_LUT, resamplePathScratch, traceSmoothPath } from './rng.js';

function drawSpray(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const radius = style.width * 1.45;
  const pad = radius * 1.2 + 2;
  const step = Math.max(4.0, style.width * 0.85);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  const particles = Math.max(4, Math.min(10, Math.round(style.width * 0.45)));
  const skipN = particles * 4;
  ctx.globalAlpha = style.opacity * 0.34;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * skipN);
    const rEff = radius * (0.75 + 0.4 * s.p);
    for (let k = 0; k < particles; k++) {
      const u = (rng() + rng()) * 0.5;
      const dist = Math.abs(u * 2 - 1) * rEff;
      const ai = (rng() * 512) & 511;
      const dotR = Math.max(0.6, style.width * (0.045 + 0.055 * rng()));
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      ctx.fillRect(px - dotR, py - dotR, dotR * 2, dotR * 2);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * skipN);
  ctx.restore();
}

function drawNeon(ctx, pts, style) {
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Layered concentric halos (source-over only, works on both light and dark backgrounds)
  const layers = [
    { mult: 2.8, alpha: 0.1 },
    { mult: 1.9, alpha: 0.2 },
    { mult: 1.25, alpha: 0.42 },
    { mult: 0.72, alpha: 0.9 },
  ];
  for (const l of layers) {
    ctx.globalAlpha = style.opacity * l.alpha;
    ctx.lineWidth = Math.max(0.6, style.width * l.mult);
    traceSmoothPath(ctx, pts);
    ctx.stroke();
  }
  // Crisp bright inner core
  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = style.opacity * 0.78;
  ctx.lineWidth = Math.max(0.5, style.width * 0.3);
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

function drawStipple(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const spread = style.width * 1.1;
  const pad = spread + style.width * 0.2 + 2;
  const step = Math.max(3.2, style.width * 0.85);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  ctx.globalAlpha = style.opacity * 0.82;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * 21);
    const dots = 3 + Math.floor(s.p * 4);
    for (let k = 0; k < dots; k++) {
      const ai = (rng() * 512) & 511;
      const dist = Math.sqrt(rng()) * spread;
      const r = Math.max(0.65, style.width * (0.07 + 0.08 * rng()));
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    }
    if (dots < 7) rng.skip((7 - dots) * 3);
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * 21);
  ctx.restore();
}

function traceStar(ctx, cx, cy, outerR, innerR, rotIdx) {
  for (let i = 0; i < 10; i++) {
    const r = (i & 1) === 0 ? outerR : innerR;
    const ai = (rotIdx + Math.round((i * 512) / 10)) & 511;
    const x = cx + COS_LUT[ai] * r;
    const y = cy + SIN_LUT[ai] * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawStars(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 2.1 + 2;
  const step = Math.max(5.5, style.width * 2.1);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  ctx.globalAlpha = style.opacity * 0.82;
  ctx.beginPath();
  let any = false;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * 9);
    const count = 1 + (rng() < 0.45 ? 1 : 0);
    for (let k = 0; k < count; k++) {
      const ai = (rng() * 512) & 511;
      const dist = rng() * style.width * 1.15;
      const outerR = Math.max(1.2, style.width * (0.32 + 0.48 * rng()) * (0.6 + 0.5 * s.p));
      const innerR = outerR * 0.42;
      const rotIdx = (rng() * 512) & 511;
      traceStar(ctx, s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, outerR, innerR, rotIdx);
      any = true;
    }
    if (count < 2) rng.skip(4);
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * 9);
  if (any) ctx.fill();
  ctx.restore();
}

export const AIR_BRUSHES = Object.freeze({
  spray: drawSpray,
  neon: drawNeon,
  stipple: drawStipple,
  stars: drawStars,
});
