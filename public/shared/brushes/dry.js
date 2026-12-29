// Dry media brushes: pencil, crayon, chalk, charcoal, dry-bristle.

import { flattenSmoothPath, resamplePath } from './rng.js';

function drawPencil(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(0.7, style.width * 0.25);
  const samples = resamplePath(pts, step);
  const grains = Math.max(4, Math.min(18, Math.round(style.width * 1.4)));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const spread = style.width * (0.32 + 0.22 * s.p);
    for (let g = 0; g < grains; g++) {
      const ang = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * spread;
      const sz = Math.max(0.45, style.width * (0.08 + 0.14 * rng()));
      ctx.globalAlpha = style.opacity * (0.18 + 0.45 * s.p * rng());
      ctx.fillRect(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, sz, sz);
    }
  }
  ctx.restore();
}

function drawCrayon(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1, style.width * 0.24);
  const samples = resamplePath(pts, step);
  const blobs = Math.max(6, Math.min(24, Math.round(style.width * 1.1)));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const rMax = style.width * (0.42 + 0.2 * s.p);
    for (let b = 0; b < blobs; b++) {
      const ang = rng() * Math.PI * 2;
      const dist = rng() * rMax;
      const w = Math.max(0.8, style.width * (0.14 + 0.16 * rng()));
      const h = Math.max(0.8, style.width * (0.1 + 0.14 * rng()));
      ctx.globalAlpha = style.opacity * (0.28 + 0.52 * rng());
      ctx.fillRect(s.x + Math.cos(ang) * dist - w * 0.5, s.y + Math.sin(ang) * dist - h * 0.5, w, h);
    }
  }
  ctx.restore();
}

function drawChalk(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1, style.width * 0.22);
  const samples = resamplePath(pts, step);
  const specks = Math.max(8, Math.min(28, Math.round(style.width * 1.2)));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const nx = -Math.sin(s.angle);
    const ny = Math.cos(s.angle);
    const tx = Math.cos(s.angle);
    const ty = Math.sin(s.angle);
    const half = style.width * 0.55;
    for (let k = 0; k < specks; k++) {
      const across = (rng() - 0.5) * 2 * half;
      const along = (rng() - 0.5) * style.width * 0.45;
      const edgeFade = 1 - Math.abs(across) / (half + 0.01);
      const r = Math.max(0.5, style.width * (0.06 + 0.1 * rng()));
      ctx.globalAlpha = style.opacity * (0.12 + 0.45 * edgeFade * rng());
      ctx.beginPath();
      ctx.arc(s.x + nx * across + tx * along, s.y + ny * across + ty * along, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawCharcoal(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1, style.width * 0.2);
  const samples = resamplePath(pts, step);
  const dust = Math.max(8, Math.min(26, Math.round(style.width * 1.15)));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    // Dense smoky core
    ctx.globalAlpha = style.opacity * (0.2 + 0.22 * s.p);
    ctx.beginPath();
    ctx.arc(s.x, s.y, style.width * (0.32 + 0.18 * s.p), 0, Math.PI * 2);
    ctx.fill();
    // Rough powdery edges
    const reach = style.width * (0.55 + 0.3 * s.p);
    for (let k = 0; k < dust; k++) {
      const ang = rng() * Math.PI * 2;
      const dist = Math.pow(rng(), 0.7) * reach;
      const sz = Math.max(0.6, style.width * (0.07 + 0.15 * rng()));
      ctx.globalAlpha = style.opacity * (0.1 + 0.38 * (1 - dist / reach) * rng());
      ctx.fillRect(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, sz, sz * 0.8);
    }
  }
  ctx.restore();
}

function drawDryBristle(ctx, pts, style, rng) {
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.fillStyle = style.color;
  ctx.lineCap = 'round';
  const count = Math.max(5, Math.min(14, Math.round(style.width * 0.55)));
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

  const smooth = flattenSmoothPath(pts);
  for (let i = 1; i < smooth.length; i++) {
    const a = smooth[i - 1];
    const b = smooth[i];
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
