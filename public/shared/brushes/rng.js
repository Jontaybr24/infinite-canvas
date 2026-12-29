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
  for (let i = 1; i < pts.length - 2; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const secondLast = pts[pts.length - 2];
  const last = pts[pts.length - 1];
  ctx.quadraticCurveTo(secondLast.x, secondLast.y, last.x, last.y);
}

// Emits C1-continuous midpoint quadratic Bezier segments for pts.length >= 3.
export function forEachSmoothQuad(pts, fn) {
  const n = pts.length;
  if (n < 3) return;
  let ax = pts[0].x;
  let ay = pts[0].y;
  let ap = pts[0].p;
  for (let i = 1; i < n - 1; i++) {
    const c = pts[i];
    const isLast = i === n - 2;
    const bx = isLast ? pts[n - 1].x : (c.x + pts[i + 1].x) * 0.5;
    const by = isLast ? pts[n - 1].y : (c.y + pts[i + 1].y) * 0.5;
    const bp = isLast ? pts[n - 1].p : (c.p + pts[i + 1].p) * 0.5;
    fn(ax, ay, ap, c.x, c.y, c.p, bx, by, bp);
    ax = bx;
    ay = by;
    ap = bp;
  }
}

function walkSmoothSegments(pts, onSeg) {
  if (pts.length < 2) return;
  if (pts.length === 2) {
    onSeg(pts[0].x, pts[0].y, pts[0].p, pts[1].x, pts[1].y, pts[1].p);
    return;
  }
  forEachSmoothQuad(pts, (ax, ay, ap, cx, cy, cp, bx, by, bp) => {
    const dev = Math.hypot(cx - (ax + bx) * 0.5, cy - (ay + by) * 0.5);
    const sub = dev < 0.25 ? 1 : Math.min(48, Math.ceil(Math.sqrt(dev * 2)));
    let px = ax;
    let py = ay;
    let pp = ap;
    for (let k = 1; k <= sub; k++) {
      const t = k / sub;
      const u = 1 - t;
      const uu = u * u;
      const ut2 = 2 * u * t;
      const tt = t * t;
      const nx = uu * ax + ut2 * cx + tt * bx;
      const ny = uu * ay + ut2 * cy + tt * by;
      const np = uu * ap + ut2 * cp + tt * bp;
      onSeg(px, py, pp, nx, ny, np);
      px = nx;
      py = ny;
      pp = np;
    }
  });
}

// Flattens the midpoint quadratic curve into smooth polyline points (<= 0.25 px sagitta).
export function flattenSmoothPath(pts) {
  if (pts.length <= 2) return pts;
  const out = [{ x: pts[0].x, y: pts[0].y, p: pts[0].p }];
  walkSmoothSegments(pts, (_x0, _y0, _p0, x1, y1, p1) => {
    out.push({ x: x1, y: y1, p: p1 });
  });
  return out;
}

// Walks along the smoothed curve emitting evenly spaced samples { x, y, p, angle }.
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
  walkSmoothSegments(pts, (x0, y0, p0, x1, y1, p1) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) return;
    const angle = Math.atan2(dy, dx);
    let d = s - carry;
    while (d <= dist) {
      const t = d / dist;
      out.push({
        x: x0 + dx * t,
        y: y0 + dy * t,
        p: p0 + (p1 - p0) * t,
        angle,
      });
      d += s;
    }
    carry = dist - (d - s);
  });
  return out;
}
