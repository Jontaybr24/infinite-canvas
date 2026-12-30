// Wet media brushes: watercolor, wet-ink, splatter.

import { COS_LUT, SIN_LUT, resamplePathScratch } from './rng.js';

function drawWatercolor(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 1.45 + 2;
  const step = Math.max(3.6, style.width * 0.68);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  const jitter = style.width * 0.18;

  for (let layer = 0; layer < 2; layer++) {
    const layerScale = 0.82 + layer * 0.32;
    ctx.globalAlpha = Math.max(0.03, style.opacity * (0.24 - layer * 0.08));
    ctx.beginPath();
    let any = false;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.skipBefore > 0) rng.skip(s.skipBefore * 4);
      const rx = style.width * (0.46 + 0.28 * s.p) * layerScale * (0.88 + 0.24 * rng());
      const ry = rx * (0.78 + 0.36 * rng());
      const ex = s.x + (rng() - 0.5) * jitter;
      const ey = s.y + (rng() - 0.5) * jitter;
      ctx.moveTo(ex + rx, ey);
      ctx.ellipse(ex, ey, rx, ry, 0, 0, Math.PI * 2);
      any = true;
    }
    if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * 4);
    if (any) ctx.fill();
  }

  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.max(0.6, style.width * 0.07);
  ctx.globalAlpha = style.opacity * 0.16;
  ctx.beginPath();
  let anyRing = false;
  for (let i = 0; i < samples.length; i += 3) {
    const s = samples[i];
    const r = style.width * (0.58 + 0.2 * s.p);
    ctx.moveTo(s.x + r, s.y);
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    anyRing = true;
  }
  if (anyRing) ctx.stroke();
  ctx.restore();
}

function drawWetInk(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 1.55 + 2;
  const step = Math.max(2.4, style.width * 0.45);
  const samples = resamplePathScratch(pts, step, false, clip, pad);

  ctx.globalAlpha = style.opacity;
  ctx.beginPath();
  let anyCore = false;
  const bleeds = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * 4);
    const bleedProb = i === 0 || i === samples.length - 1 ? 0.9 : 0.14 + 0.22 * s.p;
    const r = Math.max(0.5, style.width * (0.35 + 0.38 * s.p));
    ctx.moveTo(s.x + r, s.y);
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    anyCore = true;
    if (rng() < bleedProb) {
      const ai = (rng() * 512) & 511;
      const dist = r * (0.4 + 0.85 * rng());
      const br = r * (0.25 + 0.55 * rng());
      bleeds.push(s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, br);
    } else {
      rng.skip(3);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * 4);
  if (anyCore) ctx.fill();
  if (bleeds.length > 0) {
    ctx.globalAlpha = style.opacity * 0.45;
    ctx.beginPath();
    for (let i = 0; i < bleeds.length; i += 3) {
      const bx = bleeds[i], by = bleeds[i + 1], br = bleeds[i + 2];
      ctx.moveTo(bx + br, by);
      ctx.arc(bx, by, br, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.restore();
}

function drawSplatter(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 2.9 + 2;
  const step = Math.max(3.6, style.width * 0.9);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  ctx.globalAlpha = style.opacity * 0.82;
  ctx.beginPath();
  let anyCore = false;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * 23);
    const coreR = Math.max(0.6, style.width * (0.2 + 0.3 * s.p) * (0.6 + 0.7 * rng()));
    ctx.moveTo(s.x + coreR, s.y);
    ctx.arc(s.x, s.y, coreR, 0, Math.PI * 2);
    anyCore = true;
    const drops = 3 + Math.floor(rng() * 5);
    for (let d = 0; d < drops; d++) {
      const ai = (rng() * 512) & 511;
      const u1 = rng();
      const dist = (0.3 + u1 * Math.sqrt(u1) * 2.3) * style.width;
      const u2 = rng();
      const dr = Math.max(0.5, style.width * (0.05 + 0.22 * u2 * u2));
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      ctx.fillRect(px - dr, py - dr, dr * 2, dr * 2);
    }
    if (drops < 7) rng.skip((7 - drops) * 3);
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * 23);
  if (anyCore) ctx.fill();
  ctx.restore();
}

export const WET_BRUSHES = Object.freeze({
  watercolor: drawWatercolor,
  'wet-ink': drawWetInk,
  splatter: drawSplatter,
});
