// Shape-preserving point reduction for strokes that are small on screen.
//
// TINY: within 1/64 of the stroke's own size, so while it is under LOD_MAX_SCREEN_PX wide the
// reduced path is never more than ~0.3 px from the real one: letters stay letters.
// VOLUME: within 1/256, for the 3D fly view, which redraws every stroke on every frame.

export const LOD_MAX_SCREEN_PX = 20;
export const TINY_TOLERANCE = 1 / 64;
export const VOLUME_TOLERANCE = 1 / 256;
const MIN_POINTS_TO_REDUCE = 6;
const CORNER_COS = Math.cos((38 * Math.PI) / 180);
const MAX_POINTS = 2000; // same limit as the codec

const xs = new Float64Array(MAX_POINTS);
const ys = new Float64Array(MAX_POINTS);
const ps = new Float64Array(MAX_POINTS);
const keep = new Uint8Array(MAX_POINTS);
const stack = new Int32Array(MAX_POINTS * 2);

function pushZigZag(out, n) {
  let u = n >= 0 ? n * 2 : -n * 2 - 1;
  while (u >= 0x80) {
    out.push((u % 128) | 0x80);
    u = Math.floor(u / 128);
  }
  out.push(u);
}

// Fills xs/ys/ps with absolute lattice positions; returns the point count, or 0 when unreadable.
function readLattice(bytes) {
  const len = bytes.length;
  let off = 0;
  let n = 0;
  let field = 0;
  const abs = [0, 0, 0];
  while (off < len) {
    let u = 0;
    let mult = 1;
    let b;
    do {
      if (off >= len || mult > 2 ** 49) return 0;
      b = bytes[off++];
      u += (b & 0x7f) * mult;
      mult *= 128;
    } while (b & 0x80);
    abs[field] += u % 2 === 0 ? u / 2 : -((u + 1) / 2);
    if (++field === 3) {
      if (n >= MAX_POINTS) return 0;
      xs[n] = abs[0];
      ys[n] = abs[1];
      ps[n] = abs[2];
      n++;
      field = 0;
    }
  }
  return field === 0 ? n : 0;
}

function markKeptPoints(n, tolerance) {
  keep.fill(0, 0, n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tolSq = tolerance * tolerance;
  let top = 0;
  stack[top++] = 0;
  stack[top++] = n - 1;
  while (top > 0) {
    const b = stack[--top];
    const a = stack[--top];
    if (b - a < 2) continue;
    const ax = xs[a], ay = ys[a];
    const dx = xs[b] - ax, dy = ys[b] - ay;
    const lenSq = dx * dx + dy * dy;
    let worst = -1;
    let worstSq = tolSq;
    for (let i = a + 1; i < b; i++) {
      const px = xs[i] - ax, py = ys[i] - ay;
      let t = lenSq > 0 ? (px * dx + py * dy) / lenSq : 0;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const ex = px - t * dx, ey = py - t * dy;
      const dSq = ex * ex + ey * ey;
      if (dSq > worstSq) { worstSq = dSq; worst = i; }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack[top++] = a; stack[top++] = worst;
    stack[top++] = worst; stack[top++] = b;
  }
}

/**
 * Returns a shorter copy of an encoded point list with the same shape, or null when the stroke is
 * already short (callers then use the original). Sharp corners are written twice, because the
 * painter rounds every single point and would otherwise bend an "L" into a "C".
 */
export function reducePointBytes(ptsBytes, tolerance = TINY_TOLERANCE) {
  if (!ptsBytes || ptsBytes.length < MIN_POINTS_TO_REDUCE * 3) return null;
  const n = readLattice(ptsBytes);
  if (n < MIN_POINTS_TO_REDUCE) return null;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    if (xs[i] < x0) x0 = xs[i];
    if (xs[i] > x1) x1 = xs[i];
    if (ys[i] < y0) y0 = ys[i];
    if (ys[i] > y1) y1 = ys[i];
  }
  markKeptPoints(n, Math.max(x1 - x0, y1 - y0) * tolerance);

  const out = [];
  let written = 0;
  let prev = -1;
  let lx = 0, ly = 0, lp = 0;
  const emit = (i) => {
    written++;
    pushZigZag(out, xs[i] - lx);
    pushZigZag(out, ys[i] - ly);
    pushZigZag(out, ps[i] - lp);
    lx = xs[i]; ly = ys[i]; lp = ps[i];
  };
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    emit(i);
    if (prev >= 0 && i < n - 1) {
      let next = i + 1;
      while (!keep[next]) next++;
      const ax = xs[i] - xs[prev], ay = ys[i] - ys[prev];
      const bx = xs[next] - xs[i], by = ys[next] - ys[i];
      const len = Math.hypot(ax, ay) * Math.hypot(bx, by);
      if (len > 0 && ax * bx + ay * by < CORNER_COS * len) emit(i);
    }
    prev = i;
  }
  return written <= MAX_POINTS && out.length <= ptsBytes.length * 0.8 ? new Uint8Array(out) : null;
}
