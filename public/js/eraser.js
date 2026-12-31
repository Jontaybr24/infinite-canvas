// Exact stroke hit-testing helper for the live-canvas eraser tool.

export function pointSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// Loaded strokes keep their points packed as offsets from (ox, oy); fresh ones still hold plain points.
export function strokePoints(stroke) {
  if (stroke._pts) return stroke._pts;
  const rel = stroke._relPts;
  if (!rel) return [];
  const out = new Array(rel.length / 3);
  for (let i = 0; i < out.length; i++) {
    out[i] = { x: stroke.ox + rel[i * 3], y: stroke.oy + rel[i * 3 + 1] };
  }
  return out;
}

export function strokeDistanceToPoint(stroke, wx, wy) {
  const pts = strokePoints(stroke);
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(wx - pts[0].x, wy - pts[0].y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = pointSegmentDist(wx, wy, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    if (d < best) best = d;
  }
  return best;
}

export function findEraserHits(strokes, wx, wy, zoom, radiusPx = 16, predicate = null) {
  const worldRad = Math.max(1e-6, radiusPx / Math.max(zoom, 1e-6));
  const hits = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (predicate && !predicate(s)) continue;
    const b = s._bbox;
    if (!b) continue;
    const tol = Math.max(worldRad, s.width * 0.55);
    if (wx < b.minx - tol || wx > b.maxx + tol || wy < b.miny - tol || wy > b.maxy + tol) {
      continue;
    }
    const d = strokeDistanceToPoint(s, wx, wy);
    if (d <= tol) {
      hits.push({ stroke: s, dist: d });
    }
  }
  hits.sort((a, b) => (a.dist - b.dist) || (b.stroke.id - a.stroke.id));
  return hits.map((h) => h.stroke);
}
