// The outline of a turned shape, in face units.

import { matMulVec } from './solids.js';
import { getShape } from './space-layout.js';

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
