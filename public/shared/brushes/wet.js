// Wet media brushes: watercolor, wet-ink, splatter.

import { COS_LUT, SIN_LUT, resamplePathScratch } from './rng.js';

function drawWatercolor(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.2, style.width * 0.28);
  const samples = resamplePathScratch(pts, step, false);
  const pad = style.width * 1.45 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  const jitter = style.width * 0.18;

  // Soft translucent wash layers
  for (let layer = 0; layer < 3; layer++) {
    const layerScale = 0.75 + layer * 0.25;
    const layerAlpha = style.opacity * (0.14 - layer * 0.03);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
        rng.skip(6);
        continue;
      }
      const rx = style.width * (0.42 + 0.28 * s.p) * layerScale * (0.85 + 0.3 * rng());
      const ry = rx * (0.75 + 0.4 * rng());
      ctx.globalAlpha = Math.max(0.02, layerAlpha * (0.7 + 0.6 * rng()));
      const ex = s.x + (rng() - 0.5) * jitter;
      const ey = s.y + (rng() - 0.5) * jitter;
      const rot = rng() * Math.PI;
      ctx.beginPath();
      ctx.ellipse(ex, ey, rx, ry, rot, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Subtle wet edge pooling ring on sparse samples
  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.max(0.6, style.width * 0.07);
  ctx.globalAlpha = style.opacity * 0.16;
  ctx.beginPath();
  let anyRing = false;
  for (let i = 0; i < samples.length; i += 3) {
    const s = samples[i];
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) continue;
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
  ctx.strokeStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const step = Math.max(0.8, style.width * 0.18);
  const samples = resamplePathScratch(pts, step, false);
  const pad = style.width * 1.55 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;

  // Solid wet core
  ctx.globalAlpha = style.opacity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const bleedProb = i === 0 || i === samples.length - 1 ? 0.9 : 0.14 + 0.22 * s.p;
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
      if (rng() < bleedProb) rng.skip(4);
      continue;
    }
    const r = Math.max(0.5, style.width * (0.35 + 0.38 * s.p));
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Bleeding blotches where ink pools (slow / high pressure or ends)
    if (rng() < bleedProb) {
      const ai = (rng() * 512) & 511;
      const dist = r * (0.4 + 0.85 * rng());
      const br = r * (0.25 + 0.55 * rng());
      ctx.globalAlpha = style.opacity * (0.28 + 0.35 * rng());
      ctx.beginPath();
      ctx.arc(s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, br, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = style.opacity;
    }
  }
  ctx.restore();
}

function drawSplatter(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.5, style.width * 0.45);
  const samples = resamplePathScratch(pts, step, false);
  const pad = style.width * 2.9 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
      rng.skip(2);
      const drops = 5 + Math.floor(rng() * 8);
      rng.skip(drops * 4);
      continue;
    }
    // Core irregular drop
    const coreR = Math.max(0.6, style.width * (0.2 + 0.3 * s.p) * (0.6 + 0.7 * rng()));
    ctx.globalAlpha = style.opacity * (0.7 + 0.3 * rng());
    ctx.beginPath();
    ctx.arc(s.x, s.y, coreR, 0, Math.PI * 2);
    ctx.fill();

    // Scattered droplets up to 2.6x width
    const drops = 5 + Math.floor(rng() * 8);
    for (let d = 0; d < drops; d++) {
      const ai = (rng() * 512) & 511;
      const u1 = rng();
      const dist = (0.3 + u1 * Math.sqrt(u1) * 2.3) * style.width;
      const u2 = rng();
      const dr = Math.max(0.4, style.width * (0.04 + 0.22 * u2 * u2));
      ctx.globalAlpha = style.opacity * (0.45 + 0.55 * rng());
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      if (dr <= 1.2) {
        ctx.fillRect(px - dr, py - dr, dr * 2, dr * 2);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, dr, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

export const WET_BRUSHES = Object.freeze({
  watercolor: drawWatercolor,
  'wet-ink': drawWetInk,
  splatter: drawSplatter,
});
