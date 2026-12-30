// Dry media brushes: pencil, crayon, chalk, charcoal, dry-bristle.

import { COS_LUT, SIN_LUT, flattenSmoothPath, resamplePathScratch } from './rng.js';

function drawPencil(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 0.9 + 2;
  const step = Math.max(3.2, style.width * 0.72);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  const grains = Math.max(2, Math.min(5, Math.round(style.width * 0.42)));
  const skipN = grains * 3;
  ctx.globalAlpha = style.opacity * 0.44;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * skipN);
    const spread = style.width * (0.32 + 0.22 * s.p);
    for (let g = 0; g < grains; g++) {
      const ai = (rng() * 512) & 511;
      const dist = Math.sqrt(rng()) * spread;
      const sz = Math.max(0.65, style.width * (0.11 + 0.16 * rng()));
      ctx.fillRect(s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, sz, sz);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * skipN);
  ctx.restore();
}

function drawCrayon(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 1.0 + 2;
  const step = Math.max(3.4, style.width * 0.72);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  const blobs = Math.max(3, Math.min(6, Math.round(style.width * 0.38)));
  const skipN = blobs * 4;
  ctx.globalAlpha = style.opacity * 0.56;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * skipN);
    const rMax = style.width * (0.42 + 0.2 * s.p);
    for (let b = 0; b < blobs; b++) {
      const ai = (rng() * 512) & 511;
      const dist = rng() * rMax;
      const w = Math.max(1.1, style.width * (0.2 + 0.18 * rng()));
      const h = Math.max(1.0, style.width * (0.15 + 0.15 * rng()));
      ctx.fillRect(s.x + COS_LUT[ai] * dist - w * 0.5, s.y + SIN_LUT[ai] * dist - h * 0.5, w, h);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * skipN);
  ctx.restore();
}

function drawChalk(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 1.0 + 2;
  const step = Math.max(3.6, style.width * 0.72);
  const samples = resamplePathScratch(pts, step, true, clip, pad);
  const specks = Math.max(3, Math.min(6, Math.round(style.width * 0.38)));
  const skipN = specks * 3;
  const half = style.width * 0.55;
  ctx.globalAlpha = style.opacity * 0.38;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * skipN);
    const nx = -Math.sin(s.angle);
    const ny = Math.cos(s.angle);
    const tx = Math.cos(s.angle);
    const ty = Math.sin(s.angle);
    for (let k = 0; k < specks; k++) {
      const across = (rng() - 0.5) * 2 * half;
      const along = (rng() - 0.5) * style.width * 0.45;
      const r = Math.max(0.75, style.width * (0.1 + 0.12 * rng()));
      const px = s.x + nx * across + tx * along;
      const py = s.y + ny * across + ty * along;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * skipN);
  ctx.restore();
}

function drawCharcoal(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.fillStyle = style.color;
  const pad = style.width * 1.2 + 2;
  const step = Math.max(3.4, style.width * 0.68);
  const samples = resamplePathScratch(pts, step, false, clip, pad);
  const dust = Math.max(3, Math.min(6, Math.round(style.width * 0.38)));
  const skipN = dust * 3;
  ctx.globalAlpha = style.opacity * 0.35;
  ctx.beginPath();
  let anyCore = false;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const r = style.width * (0.35 + 0.18 * s.p);
    ctx.moveTo(s.x + r, s.y);
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    anyCore = true;
  }
  if (anyCore) ctx.fill();
  ctx.globalAlpha = style.opacity * 0.28;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.skipBefore > 0) rng.skip(s.skipBefore * skipN);
    const reach = style.width * (0.55 + 0.3 * s.p);
    for (let k = 0; k < dust; k++) {
      const ai = (rng() * 512) & 511;
      const u = rng();
      const dist = Math.sqrt(u * Math.sqrt(u)) * reach;
      const sz = Math.max(0.85, style.width * (0.1 + 0.16 * rng()));
      ctx.fillRect(s.x + COS_LUT[ai] * dist, s.y + SIN_LUT[ai] * dist, sz, sz * 0.8);
    }
  }
  if (samples.trailingSkipped > 0) rng.skip(samples.trailingSkipped * skipN);
  ctx.restore();
}

function drawDryBristle(ctx, pts, style, rng, clip) {
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineCap = 'round';
  const count = Math.max(4, Math.min(8, Math.round(style.width * 0.38)));
  const offsets = [];
  for (let b = 0; b < count; b++) {
    const t = count === 1 ? 0 : (b / (count - 1)) * 2 - 1;
    offsets.push({
      off: t * style.width * 0.48 + (rng() - 0.5) * style.width * 0.08,
      w: Math.max(0.5, (style.width / count) * (0.65 + 0.7 * rng())),
      skipChance: 0.08 + 0.28 * Math.abs(t),
      alpha: 0.45 + 0.5 * rng(),
    });
  }

  if (pts.length === 1) {
    const p0 = pts[0];
    for (const br of offsets) {
      ctx.globalAlpha = style.opacity * br.alpha;
      ctx.beginPath();
      ctx.arc(p0.x + br.off, p0.y, br.w * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const pad = style.width + 2;
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;

  const smooth = flattenSmoothPath(pts, 4);
  for (let i = 1; i < smooth.length; i++) {
    const a = smooth[i - 1];
    const b = smooth[i];
    if (clip && ((a.x < cMinX && b.x < cMinX) || (a.x > cMaxX && b.x > cMaxX)
      || (a.y < cMinY && b.y < cMinY) || (a.y > cMaxY && b.y > cMaxY))) {
      rng.skip(offsets.length);
      continue;
    }
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const nx = -Math.sin(ang);
    const ny = Math.cos(ang);
    const p = (a.p + b.p) * 0.5;
    for (let k = 0; k < offsets.length; k++) {
      const br = offsets[k];
      if (rng() < br.skipChance * (1.2 - p * 0.7)) continue;
      ctx.globalAlpha = style.opacity * br.alpha * (0.5 + 0.5 * p);
      ctx.lineWidth = br.w;
      ctx.beginPath();
      ctx.moveTo(a.x + nx * br.off, a.y + ny * br.off);
      ctx.lineTo(b.x + nx * br.off, b.y + ny * br.off);
      ctx.stroke();
    }
  }
  ctx.restore();
}

export const DRY_BRUSHES = Object.freeze({
  pencil: drawPencil,
  crayon: drawCrayon,
  chalk: drawChalk,
  charcoal: drawCharcoal,
  'dry-bristle': drawDryBristle,
});
