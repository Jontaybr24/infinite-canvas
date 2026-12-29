// Wet media brushes: watercolor, wet-ink, splatter.

import { resamplePath } from './rng.js';

function drawWatercolor(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.2, style.width * 0.28);
  const samples = resamplePath(pts, step);

  // Soft translucent wash layers
  for (let layer = 0; layer < 3; layer++) {
    const layerScale = 0.75 + layer * 0.25;
    const layerAlpha = style.opacity * (0.14 - layer * 0.03);
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const jitter = style.width * 0.18;
      const rx = style.width * (0.42 + 0.28 * s.p) * layerScale * (0.85 + 0.3 * rng());
      const ry = rx * (0.75 + 0.4 * rng());
      ctx.globalAlpha = Math.max(0.02, layerAlpha * (0.7 + 0.6 * rng()));
      ctx.save();
      ctx.translate(s.x + (rng() - 0.5) * jitter, s.y + (rng() - 0.5) * jitter);
      ctx.rotate(rng() * Math.PI);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Subtle wet edge pooling ring on sparse samples
  ctx.strokeStyle = style.color;
  ctx.lineWidth = Math.max(0.6, style.width * 0.07);
  for (let i = 0; i < samples.length; i += 3) {
    const s = samples[i];
    ctx.globalAlpha = style.opacity * 0.16;
    ctx.beginPath();
    ctx.arc(s.x, s.y, style.width * (0.58 + 0.2 * s.p), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawWetInk(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  ctx.strokeStyle = style.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const step = Math.max(0.8, style.width * 0.18);
  const samples = resamplePath(pts, step);

  // Solid wet core
  ctx.globalAlpha = style.opacity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const r = Math.max(0.5, style.width * (0.35 + 0.38 * s.p));
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();

    // Bleeding blotches where ink pools (slow / high pressure or ends)
    const bleedProb = i === 0 || i === samples.length - 1 ? 0.9 : 0.14 + 0.22 * s.p;
    if (rng() < bleedProb) {
      const ang = rng() * Math.PI * 2;
      const dist = r * (0.4 + 0.85 * rng());
      const br = r * (0.25 + 0.55 * rng());
      ctx.globalAlpha = style.opacity * (0.28 + 0.35 * rng());
      ctx.beginPath();
      ctx.arc(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, br, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = style.opacity;
    }
  }
  ctx.restore();
}

function drawSplatter(ctx, pts, style, rng) {
  ctx.save();
  ctx.fillStyle = style.color;
  const step = Math.max(1.5, style.width * 0.45);
  const samples = resamplePath(pts, step);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    // Core irregular drop
    const coreR = Math.max(0.6, style.width * (0.2 + 0.3 * s.p) * (0.6 + 0.7 * rng()));
    ctx.globalAlpha = style.opacity * (0.7 + 0.3 * rng());
    ctx.beginPath();
    ctx.arc(s.x, s.y, coreR, 0, Math.PI * 2);
    ctx.fill();

    // Scattered droplets up to 2.6x width
    const drops = 5 + Math.floor(rng() * 8);
    for (let d = 0; d < drops; d++) {
      const ang = rng() * Math.PI * 2;
      const dist = (0.3 + Math.pow(rng(), 1.35) * 2.3) * style.width;
      const dr = Math.max(0.4, style.width * (0.04 + 0.22 * Math.pow(rng(), 2)));
      ctx.globalAlpha = style.opacity * (0.45 + 0.55 * rng());
      ctx.beginPath();
      ctx.arc(s.x + Math.cos(ang) * dist, s.y + Math.sin(ang) * dist, dr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export const WET_BRUSHES = Object.freeze({
  watercolor: drawWatercolor,
  'wet-ink': drawWetInk,
  splatter: drawSplatter,
});
