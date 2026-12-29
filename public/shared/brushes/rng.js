// Deterministic PRNG (Mulberry32) and shared path helpers for brushes.

export function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function traceSmoothPath(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.01, pts[0].y + 0.01);
    return;
  }
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

// Walks along polyline emitting evenly spaced samples { x, y, p, angle }.
export function resamplePath(pts, step) {
  const s = Math.max(0.25, step);
  const out = [];
  if (pts.length === 0) return out;
  const firstAngle = pts.length > 1
    ? Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x)
    : 0;
  out.push({ x: pts[0].x, y: pts[0].y, p: pts[0].p, angle: firstAngle });
  if (pts.length === 1) return out;

  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) continue;
    const angle = Math.atan2(dy, dx);
    let d = s - carry;
    while (d <= dist) {
      const t = d / dist;
      out.push({
        x: a.x + dx * t,
        y: a.y + dy * t,
        p: a.p + (b.p - a.p) * t,
        angle,
      });
      d += s;
    }
    carry = dist - (d - s);
  }
  return out;
}
