// Air and effect brushes: spray, neon, stipple, stars.

import { COS_LUT, SIN_LUT, resamplePathScratch, traceSmoothPath } from './rng.js';

function drawSpray(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(2.0, style.width * 0.42);
  const samples = resamplePathScratch(pts, step, false);
  const radius = style.width * 1.45;
  const particles = Math.max(6, Math.min(32, Math.round(style.width * 1.1)));
  const pad = radius * 1.2 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  const skipN = particles * 4;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
      rng.skip(skipN);
      continue;
    }
    const rEff = radius * (0.75 + 0.4 * s.p);
    const invR = 1 / (rEff + 0.01);
    for (let k = 0; k < particles; k++) {
      const u = (rng() + rng()) * 0.5;
      const dist = Math.abs(u * 2 - 1) * rEff;
      const ai = (rng() * 512) & 511;
      const dotR = Math.max(0.45, style.width * (0.03 + 0.045 * rng()));
      ctx.globalAlpha = style.opacity * (0.14 + 0.42 * (1 - dist * invR));
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      if (dotR <= 1.2) {
        ctx.fillRect(px - dotR, py - dotR, dotR * 2, dotR * 2);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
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
  const step = Math.max(1.5, style.width * 0.45);
  const samples = resamplePathScratch(pts, step, false);
  const spread = style.width * 1.1;
  const pad = spread + style.width * 0.2 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dots = 4 + Math.floor(s.p * 8);
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
      rng.skip(dots * 4);
      continue;
    }
    for (let k = 0; k < dots; k++) {
      const ai = (rng() * 512) & 511;
      const dist = Math.sqrt(rng()) * spread;
      const r = Math.max(0.55, style.width * (0.06 + 0.08 * rng()));
      ctx.globalAlpha = style.opacity * (0.65 + 0.35 * rng());
      const px = s.x + COS_LUT[ai] * dist;
      const py = s.y + SIN_LUT[ai] * dist;
      if (r <= 1.2) {
        ctx.fillRect(px - r, py - r, r * 2, r * 2);
      } else {
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

function traceStar(ctx, cx, cy, outerR, innerR, rot) {
  const spikes = 5;
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = rot + (i * Math.PI) / spikes;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawStars(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(3, style.width * 1.35);
  const samples = resamplePathScratch(pts, step, false);
  const pad = style.width * 2.1 + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const count = 1 + (rng() < 0.55 ? 1 : 0);
    if (clip && (s.x < cMinX || s.x > cMaxX || s.y < cMinY || s.y > cMaxY)) {
      rng.skip(count * 5);
      continue;
    }
    for (let k = 0; k < count; k++) {
      const ai = (rng() * 512) & 511;
      const dist = rng() * style.width * 1.15;
      const outerR = Math.max(1.2, style.width * (0.3 + 0.5 * rng()) * (0.6 + 0.5 * s.p));
      const innerR = outerR * 0.42;
      const rot = rng() * Math.PI * 2;
      ctx.globalAlpha = style.opacity * (0.55 + 0.45 * rng());
      traceStar(ctx, s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, outerR, innerR, rot);
      ctx.fill();
    }
  }
  ctx.restore();
}

export const AIR_BRUSHES = Object.freeze({
  spray: drawSpray,
  neon: drawNeon,
  stipple: drawStipple,
  stars: drawStars,
});
