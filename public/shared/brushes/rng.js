// Deterministic PRNG (Mulberry32), trig LUTs, and zero-alloc path helpers for brushes.

export const TRIG_LUT_SIZE = 512;
export const COS_LUT = new Float32Array(TRIG_LUT_SIZE);
export const SIN_LUT = new Float32Array(TRIG_LUT_SIZE);
for (let i = 0; i < TRIG_LUT_SIZE; i++) {
  const a = (i / TRIG_LUT_SIZE) * Math.PI * 2;
  COS_LUT[i] = Math.cos(a);
  SIN_LUT[i] = Math.sin(a);
}

export function makeRng(seed) {
  let a = seed >>> 0;
  function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  next.skip = (count) => {
    if (count > 0) a = (a + Math.imul(count, 0x6d2b79f5)) >>> 0;
  };
  return next;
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

function walkSmoothSegments(pts, onSeg, minDevSq = 0.0625, maxSub = 32) {
  if (pts.length < 2) return;
  if (pts.length === 2) {
    onSeg(pts[0].x, pts[0].y, pts[0].p, pts[1].x, pts[1].y, pts[1].p);
    return;
  }
  forEachSmoothQuad(pts, (ax, ay, ap, cx, cy, cp, bx, by, bp) => {
    const ddx = cx - (ax + bx) * 0.5;
    const ddy = cy - (ay + by) * 0.5;
    const devSq = ddx * ddx + ddy * ddy;
    const sub = devSq < minDevSq ? 1 : Math.min(maxSub, Math.ceil(Math.sqrt(Math.sqrt(devSq) * 2)));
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
export function flattenSmoothPath(pts, maxSub = 16) {
  if (pts.length <= 2) return pts;
  const out = [{ x: pts[0].x, y: pts[0].y, p: pts[0].p }];
  walkSmoothSegments(pts, (_x0, _y0, _p0, x1, y1, p1) => {
    out.push({ x: x1, y: y1, p: p1 });
  }, 0.2, maxSub);
  return out;
}

const samplePool = [];
const sampleView = [];

// Zero-allocation curve resampler for synchronous brush loops (reuses pooled sample objects).
// When clip + pad are provided, segments fully outside the padded clip rect skip emitting samples
// and accumulate `skipBefore` so brushes advance their PRNG in O(1) with bit-identical output!
export function resamplePathScratch(pts, step, needAngle = true, clip = null, pad = 0) {
  const s = Math.max(0.25, step);
  if (pts.length === 0) {
    sampleView.length = 0;
    return sampleView;
  }
  const cMinX = clip ? clip.minx - pad : -Infinity;
  const cMaxX = clip ? clip.maxx + pad : Infinity;
  const cMinY = clip ? clip.miny - pad : -Infinity;
  const cMaxY = clip ? clip.maxy + pad : Infinity;
  let count = 0;
  let skipped = 0;
  const push = (x, y, p, angle) => {
    if (clip && (x < cMinX || x > cMaxX || y < cMinY || y > cMaxY)) {
      skipped++;
      return;
    }
    let slot = samplePool[count];
    if (!slot) {
      slot = { x: 0, y: 0, p: 0, angle: 0, skipBefore: 0 };
      samplePool[count] = slot;
    }
    slot.x = x;
    slot.y = y;
    slot.p = p;
    slot.angle = angle;
    slot.skipBefore = skipped;
    skipped = 0;
    sampleView[count++] = slot;
  };

  const firstAngle = needAngle && pts.length > 1
    ? Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x)
    : 0;
  push(pts[0].x, pts[0].y, pts[0].p, firstAngle);
  if (pts.length === 1) {
    sampleView.length = count;
    sampleView.trailingSkipped = skipped;
    return sampleView;
  }

  let carry = 0;
  const minDevSq = Math.max(0.25, s * s * 0.14);
  walkSmoothSegments(pts, (x0, y0, p0, x1, y1, p1) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const distSq = dx * dx + dy * dy;
    if (distSq < 1e-12) return;
    const dist = Math.sqrt(distSq);
    if (clip && ((x0 < cMinX && x1 < cMinX) || (x0 > cMaxX && x1 > cMaxX)
      || (y0 < cMinY && y1 < cMinY) || (y0 > cMaxY && y1 > cMaxY))) {
      const rem = dist - (s - carry);
      if (rem >= 0) {
        const steps = 1 + Math.floor(rem / s);
        skipped += steps;
        carry = rem - (steps - 1) * s;
      } else {
        carry += dist;
      }
      return;
    }
    const invDist = 1 / dist;
    const angle = needAngle ? Math.atan2(dy, dx) : 0;
    let d = s - carry;
    while (d <= dist) {
      const t = d * invDist;
      push(x0 + dx * t, y0 + dy * t, p0 + (p1 - p0) * t, angle);
      d += s;
    }
    carry = dist - (d - s);
  }, minDevSq, 8);
  sampleView.length = count;
  sampleView.trailingSkipped = skipped;
  return sampleView;
}

// Walks along the smoothed curve emitting evenly spaced samples { x, y, p, angle }.
export function resamplePath(pts, step, needAngle = true) {
  const view = resamplePathScratch(pts, step, needAngle);
  const out = new Array(view.length);
  for (let i = 0; i < view.length; i++) {
    const v = view[i];
    out[i] = { x: v.x, y: v.y, p: v.p, angle: v.angle };
  }
  return out;
}
