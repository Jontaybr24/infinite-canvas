// Keeps 3D drawings inside their shape: where the shape ends on the screen and in the depth, and which
// parts of a line lie in it. The flat square has no inside; its drawings live in the cube around it and are
// seen through the square like through a window. Lengths are face units.

import { matMulVec } from './solids.js';
import { bodyOf, getShape } from './space-layout.js';

const corners = new Map(); // name -> every corner once
function cornersOf(name) {
  if (!corners.has(name)) {
    const seen = new Map();
    for (const f of getShape(name).faces) {
      for (const [u, v] of f.poly) {
        const p = [0, 1, 2].map((k) => f.c[k] + u * f.U[k] + v * f.V[k]);
        seen.set(p.map((n) => Math.round(n * 1e6)).join(), p);
      }
    }
    corners.set(name, [...seen.values()]);
  }
  return corners.get(name);
}

// Outline of a turned shape as the person sees it, as [[x, y], ...] around its center.
export function silhouette(name, M) {
  const pts = cornersOf(name).map((p) => matMulVec(M, p)).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1) {
        const a = out[out.length - 2], b = out[out.length - 1];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 1e-12) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.slice().reverse())].map(([x, y]) => [x, y]);
}

// From where to where the line of sight through (x, y) runs inside the shape, or null beside it.
export function depthRange(name, M, x, y) {
  const p = [M[0] * x + M[3] * y, M[1] * x + M[4] * y, M[2] * x + M[5] * y];
  if (name === 'flat') {
    if (Math.abs(M[8]) < 1e-6) return null;
    const d = -p[2] / M[8];
    if (Math.abs(p[0] + d * M[6]) > 1 || Math.abs(p[1] + d * M[7]) > 1) return null;
  }
  const body = bodyOf(name);
  let near = -Infinity;
  let far = Infinity;
  for (const { n } of body.faces) {
    const room = body.centerDist - (n[0] * p[0] + n[1] * p[1] + n[2] * p[2]);
    const slope = n[0] * M[6] + n[1] * M[7] + n[2] * M[8];
    if (Math.abs(slope) < 1e-9) { if (room < 0) return null; } else if (slope > 0) far = Math.min(far, room / slope);
    else near = Math.max(near, room / slope);
  }
  return near <= far ? [near, far] : null;
}

const SLACK = 1.002; // a line that was drawn along a wall stays whole

// Cuts a line at the walls of its shape. `xyz` holds three numbers per point in units of `unit` per face
// unit, `p` the pen pressure. Returns { xyz, p, starts }, where `starts` marks points that begin a new
// piece, or null when the whole line is inside already.
export function cutToShape(name, xyz, p, unit = 1) {
  const body = bodyOf(name);
  const wall = body.centerDist * unit * SLACK;
  const n = p.length;
  const room = (i, f) => wall - (f.n[0] * xyz[i * 3] + f.n[1] * xyz[i * 3 + 1] + f.n[2] * xyz[i * 3 + 2]);
  const inside = (i) => body.faces.every((f) => room(i, f) >= 0);
  let whole = true;
  for (let i = 0; i < n && whole; i++) whole = inside(i);
  if (whole) return null;
  const out = [];
  const press = [];
  const starts = [];
  const add = (i, t, start) => {
    for (let k = 0; k < 3; k++) { const a = xyz[i * 3 + k]; out.push(t > 0 ? a + (xyz[i * 3 + 3 + k] - a) * t : a); }
    press.push(t > 0 ? p[i] + (p[i + 1] - p[i]) * t : p[i]);
    starts.push(start ? 1 : 0);
  };
  let open = false; // the piece so far ends at point i
  for (let i = 0; i < n - 1; i++) {
    let from = 0;
    let to = 1;
    for (const f of body.faces) {
      const a = room(i, f), b = room(i + 1, f);
      if (a < 0 && b < 0) { to = -1; break; }
      if (a < 0) from = Math.max(from, a / (a - b)); else if (b < 0) to = Math.min(to, a / (a - b));
    }
    if (from >= to) { open = false; continue; }
    if (!open) add(i, from, true);
    add(i, to, false);
    open = to === 1;
  }
  return { xyz: Float64Array.from(out), p: Float32Array.from(press), starts: Uint8Array.from(starts) };
}
