// Paints 3D brush marks with the real brushes, seen from the fly camera, and finds the mark under a finger.

import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { traceSmoothPath } from '../shared/brushes/rng.js';

const MARGIN_PX = 80;
const SOLID = new Set(['pen', 'fineliner']); // brushes whose pieces may overlap without showing it
const WIDTH_STEP = 1.09; // a mark that runs towards the camera is painted in pieces of nearly equal width

const smooth = (t) => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return c * c * (3 - 2 * c); };
const pool = [];

function pointAt(i) {
  while (pool.length <= i) pool.push({ x: 0, y: 0, p: 0, z: 0 });
  return pool[i];
}

export function spaceDepth(m, view) {
  const { M, pos } = view;
  const [x, y, z] = m.off;
  return M[6] * (m.cx + x - pos[0]) + M[7] * (m.cy + y - pos[1]) + M[8] * (m.cz + z - pos[2]);
}

// Strength 0..1: gentle haze with distance, and marks the camera is about to fly through melt away.
export function spaceStrength(m, vz, view, lineWidth) {
  const near = smooth((vz + m.radius) / view.camDist / 0.12);
  const huge = 1 - smooth((lineWidth / Math.min(view.vw, view.vh) - 0.7) / 0.8);
  return near * huge * (1 - 0.3 * smooth((vz / view.camDist - 1) / 1.5)) * (m.fade ?? 1);
}

function project(m, i, view, out) {
  const { M, pos, near, fLen, halfW, halfH } = view;
  const j = i * 3;
  const x = m.p3[j] + m.off[0] - pos[0], y = m.p3[j + 1] + m.off[1] - pos[1], z = m.p3[j + 2] + m.off[2] - pos[2];
  const vz = M[6] * x + M[7] * y + M[8] * z;
  if (vz < near) return false;
  const k = fLen / vz;
  out.x = halfW + (M[0] * x + M[1] * y + M[2] * z) * k;
  out.y = halfH + (M[3] * x + M[4] * y + M[5] * z) * k;
  out.p = m.p[i];
  out.z = vz;
  return true;
}

// Dark ink would drown in the dark space: it gets a faint light rim.
const rims = new Map();
export function needsRim(color) {
  if (!rims.has(color)) {
    const n = parseInt(color.slice(1), 16);
    if (rims.size > 500) rims.clear();
    rims.set(color, 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) < 62);
  }
  return rims.get(color);
}
export const RIM = 'rgba(176, 200, 255, 0.4)';

// The curve a brush draws through points on the screen, cut where the depth `z` has changed by a step. The pieces lie
// exactly on the curve that the whole mark would be, so a mark keeps its shape while the volume turns.
export function piecesOf(pts) {
  const mid = (a, b, t = 0.5) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, p: a.p + (b.p - a.p) * t, z: a.z + (b.z - a.z) * t });
  const out = [];
  const n = pts.length;
  let list = null;
  let low = 0, high = 0, parts = 0;
  const close = (end) => { if (list) { list.push(end); out.push({ list, z: Math.sqrt(low * high) }); list = null; } };
  let a = pts[0];
  for (let i = 1; i < Math.max(2, n - 1); i++) { // as forEachSmoothQuad in rng.js: from a to b, bent towards c
    const c = n > 2 ? pts[i] : mid(pts[0], pts[1]);
    const b = i >= n - 2 ? pts[n - 1] : mid(c, pts[i + 1]);
    const deep = Math.max(a.z, b.z, c.z) / Math.min(a.z, b.z, c.z);
    const count = Math.min(24, Math.max(1, Math.ceil(Math.log(deep) / Math.log(WIDTH_STEP))));
    if (count !== parts) close(a);
    parts = count;
    const at = (t) => mid(mid(a, c, t), mid(c, b, t), t);
    for (let k = 0; k < count; k++) {
      const from = k ? at(k / count) : a, to = k < count - 1 ? at((k + 1) / count) : b;
      const turn = k ? mid(mid(a, c, k / count), mid(c, b, k / count), (k + 1) / count) : mid(a, c, 1 / count);
      const near = Math.min(from.z, to.z), far = Math.max(from.z, to.z);
      if (list && Math.max(high, far) / Math.min(low, near) > WIDTH_STEP) close(from);
      if (!list) { list = [from]; low = near; high = far; }
      list.push(turn);
      low = Math.min(low, near);
      high = Math.max(high, far);
    }
    a = b;
  }
  close(a);
  return out;
}

export function paintSpaceMark(ctx, m, view, alpha, rim = true) {
  const runs = [];
  let run = null;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < m.count; i++) {
    const pt = pointAt(i);
    if (!project(m, i, view, pt)) { run = null; continue; }
    if (!run) { run = []; runs.push(run); }
    run.push(pt);
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const widthAt = (z) => (m.width3D * view.fLen) / z;
  for (const pts of runs) {
    let far = 0;
    let close = Infinity;
    for (const pt of pts) { if (pt.z > far) far = pt.z; if (pt.z < close) close = pt.z; }
    const pad = MARGIN_PX + widthAt(close) * 2;
    if (maxX < -pad || minX > view.vw + pad || maxY < -pad || minY > view.vh + pad) return;
    const style = { color: m.color, opacity: m.opacity * alpha, width: 1 };
    if (rim && needsRim(m.color)) {
      traceSmoothPath(ctx, pts);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.globalAlpha = style.opacity;
      ctx.strokeStyle = RIM;
      ctx.lineWidth = widthAt((far + close) / 2) + 2.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // See-through marks stay in one piece: overlapping ends would show as spots.
    if (far / close <= WIDTH_STEP || style.opacity < 0.97 || !SOLID.has(m.brush)) {
      style.width = widthAt(Math.sqrt(far * close));
      drawStrokeToCtx(ctx, pts, style, m.brush, m.seed);
      continue;
    }
    for (const { list, z } of piecesOf(pts)) {
      style.width = widthAt(z);
      drawStrokeToCtx(ctx, list, style, m.brush, m.seed);
    }
  }
}

// Outline of a mark a moderator has selected.
export function traceMark(ctx, m, view) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [color, width] of [['rgba(255, 255, 255, 0.88)', 6], ['#ef4444', 2.8]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let open = false;
    for (let i = 0; i < m.count; i++) {
      if (!project(m, i, view, A)) { open = false; continue; }
      if (open) ctx.lineTo(A.x, A.y);
      else { ctx.moveTo(A.x, A.y); ctx.lineTo(A.x + 0.01, A.y); }
      open = true;
    }
    ctx.stroke();
  }
  ctx.restore();
}

const A = { x: 0, y: 0, p: 0, z: 0 };
const B = { x: 0, y: 0, p: 0, z: 0 };

// Marks within `reach` px of a spot, closest to the finger first: [{ mark, gap, z }].
export function marksAt(marks, sx, sy, view, reach) {
  const hits = [];
  for (const m of marks) {
    const vz = spaceDepth(m, view);
    if (vz + m.radius < view.near) continue;
    const { M, pos, fLen, halfW, halfH } = view;
    if (vz > m.radius * 1.5) {
      const x = m.cx + m.off[0] - pos[0], y = m.cy + m.off[1] - pos[1], z = m.cz + m.off[2] - pos[2];
      const k = fLen / vz;
      const far = Math.hypot(halfW + (M[0] * x + M[1] * y + M[2] * z) * k - sx, halfH + (M[3] * x + M[4] * y + M[5] * z) * k - sy);
      if (far > (m.radius * fLen) / (vz - m.radius) + reach) continue;
    }
    let gap = Infinity;
    let depth = 0;
    let had = project(m, 0, view, A);
    if (had && m.count === 1) { gap = Math.hypot(A.x - sx, A.y - sy); depth = A.z; }
    for (let i = 1; i < m.count; i++) {
      const has = project(m, i, view, B);
      if (had && has) {
        const dx = B.x - A.x, dy = B.y - A.y;
        const len = dx * dx + dy * dy;
        const t = len > 0 ? Math.max(0, Math.min(1, ((sx - A.x) * dx + (sy - A.y) * dy) / len)) : 0;
        const d = Math.hypot(A.x + dx * t - sx, A.y + dy * t - sy);
        if (d < gap) { gap = d; depth = A.z + (B.z - A.z) * t; }
      }
      had = has;
      A.x = B.x; A.y = B.y; A.z = B.z;
    }
    const half = depth > 0 ? (m.width3D * fLen) / depth / 2 : 0;
    if (gap <= Math.max(reach, half)) hits.push({ mark: m, gap: Math.max(0, gap - half), z: depth });
  }
  return hits.sort((a, b) => (a.gap - b.gap) || (a.z - b.z));
}
