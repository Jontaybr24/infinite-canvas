// Brushes draw a smooth curve through the points of a line: it bends around each one, from the middle of one
// step to the middle of the next. Where a line was thinned out to long steps, a sharp turn would become a wide arc.

// How far the curve stays away from `c` between `a` and `b`
function missedBy(a, c, b) {
  const ux = (b.x - a.x) / 2, uy = (b.y - a.y) / 2, uz = ((b.z || 0) - (a.z || 0)) / 2; // between the middles
  const vx = (c.x - a.x) / 2, vy = (c.y - a.y) / 2, vz = ((c.z || 0) - (a.z || 0)) / 2;
  const len = ux * ux + uy * uy + uz * uz;
  const t = len > 0 ? Math.max(0, Math.min(1, (ux * vx + uy * vy + uz * vz) / len)) : 0;
  return Math.hypot(vx - ux * t, vy - uy * t, vz - uz * t) / 2;
}

// `slim` is `pts` with points left out (the same objects). Puts one back on both sides of each turn that the
// curve would otherwise cut by more than about a pixel. `tolerance` is a third of that.
export function keepTurns(pts, slim, tolerance) {
  if (slim.length < 3 || slim.length === pts.length) return slim;
  const at = new Map(pts.map((p, i) => [p, i]));
  const kept = slim.map((p) => at.get(p));
  const out = new Set(kept);
  const far = (i, k) => Math.hypot(pts[i].x - pts[k].x, pts[i].y - pts[k].y, (pts[i].z || 0) - (pts[k].z || 0));
  for (let n = 1; n < kept.length - 1; n++) {
    const i = kept[n];
    if (missedBy(pts[kept[n - 1]], pts[i], pts[kept[n + 1]]) <= tolerance * 3) continue;
    for (const [step, end] of [[-1, kept[n - 1]], [1, kept[n + 1]]]) {
      let k = i + step;
      while (k !== end && far(i, k) < tolerance * 4) k += step;
      out.add(k);
    }
  }
  return out.size === slim.length ? slim : [...out].sort((a, b) => a - b).map((i) => pts[i]);
}
