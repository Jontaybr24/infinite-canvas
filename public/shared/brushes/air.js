// Air and effect brushes: spray, neon, stipple, stars.

import { resamplePath, traceSmoothPath } from './rng.js';

function drawSpray(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.5, style.width * 0.35);
  const samples = resamplePath(pts, step);
  const radius = style.width * 1.45;
  const particles = Math.max(12, Math.min(48, Math.round(style.width * 1.4)));
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const rEff = radius * (0.75 + 0.4 * s.p);
    for (let k = 0; k < particles; k++) {
      // Gaussian-like falloff using sum of two uniforms
      const u = (rng() + rng()) * 0.5;
      const dist = Math.abs(u * 2 - 1) * rEff;
      const ang = rng() * Math.PI * 2;
      const dotR = Math.max(0.45, style.width * (0.03 + 0.045 * rng()));
      ctx.globalAlpha = style.opacity * (0.14 + 0.42 * (1 - dist / (rEff + 0.01)));
      ctx.beginPath();
      ctx.arc(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, dotR, 0, Math.PI * 2);
      ctx.fill();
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

function drawStipple(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.5, style.width * 0.45);
  const samples = resamplePath(pts, step);
  const spread = style.width * 1.1;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dots = 4 + Math.floor(s.p * 8);
    for (let k = 0; k < dots; k++) {
      const ang = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * spread;
      const r = Math.max(0.55, style.width * (0.06 + 0.08 * rng()));
      ctx.globalAlpha = style.opacity * (0.65 + 0.35 * rng());
      ctx.beginPath();
      ctx.arc(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, r, 0, Math.PI * 2);
      ctx.fill();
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

function drawStars(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(3, style.width * 1.35);
  const samples = resamplePath(pts, step);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const count = 1 + (rng() < 0.55 ? 1 : 0);
    for (let k = 0; k < count; k++) {
      const ang = rng() * Math.PI * 2;
      const dist = rng() * style.width * 1.15;
      const outerR = Math.max(1.2, style.width * (0.3 + 0.5 * rng()) * (0.6 + 0.5 * s.p));
      const innerR = outerR * 0.42;
      const rot = rng() * Math.PI * 2;
      ctx.globalAlpha = style.opacity * (0.55 + 0.45 * rng());
      traceStar(ctx, s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, outerR, innerR, rot);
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
