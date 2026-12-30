// Hit-testing and selection highlight helpers for canvas moderation (/master/canvas/:id, /mod/canvas/:id).

export function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentHitsRect(ax, ay, bx, by, minx, miny, maxx, maxy) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const tests = [[-dx, ax - minx], [dx, maxx - ax], [-dy, ay - miny], [dy, maxy - ay]];
  for (let i = 0; i < 4; i++) {
    const p = tests[i][0];
    const q = tests[i][1];
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return true;
}

function strokeDistanceToPoint(s, wx, wy) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(wx - pts[0].x, wy - pts[0].y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const d = pointSegDist(wx, wy, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y);
    if (d < best) best = d;
  }
  return best;
}

export function findHitsAt(strokes, wx, wy, zoom, isTouch) {
  const minTol = (isTouch ? 22 : 10) / zoom;
  const hits = [];
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || wx < b.minx - minTol || wx > b.maxx + minTol || wy < b.miny - minTol || wy > b.maxy + minTol) {
      continue;
    }
    const d = strokeDistanceToPoint(s, wx, wy);
    const tol = Math.max(s.width * 0.55, minTol);
    if (d <= tol) {
      const nearCenter = d <= Math.max(minTol, s.width * 0.25) ? 0 : 1;
      const excess = Math.max(0, d - minTol * 0.4);
      hits.push({ stroke: s, nearCenter, excess });
    }
  }
  hits.sort((a, b) => (a.nearCenter - b.nearCenter)
    || (a.excess - b.excess)
    || (b.stroke.id - a.stroke.id));
  return hits.map((h) => h.stroke);
}

function strokeIntersectsBox(s, w0, w1, pad) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return false;
  const minx = w0.x - pad;
  const maxx = w1.x + pad;
  const miny = w0.y - pad;
  const maxy = w1.y + pad;
  if (pts.length === 1) {
    return pts[0].x >= minx && pts[0].x <= maxx && pts[0].y >= miny && pts[0].y <= maxy;
  }
  for (let i = 1; i < pts.length; i++) {
    if (segmentHitsRect(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, minx, miny, maxx, maxy)) {
      return true;
    }
  }
  return false;
}

export function findStrokesInBox(strokes, w0, w1, zoom) {
  const out = [];
  const tightCap = 10 / zoom;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || b.maxx < w0.x || b.minx > w1.x || b.maxy < w0.y || b.miny > w1.y) continue;
    if (strokeIntersectsBox(s, w0, w1, Math.min(s.width * 0.5, tightCap))) out.push(s.id);
  }
  if (out.length > 0) return out;
  for (const s of strokes) {
    const b = s._bbox;
    if (!b || b.maxx < w0.x || b.minx > w1.x || b.maxy < w0.y || b.miny > w1.y) continue;
    if (strokeIntersectsBox(s, w0, w1, Math.max(s.width * 0.5, 6 / zoom))) out.push(s.id);
  }
  return out;
}

export function traceStrokeHighlight(ctx, s, camera, vw, vh, color, haloWidth, coreWidth) {
  const pts = s._pts;
  if (!pts || pts.length === 0) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    const p = camera.worldToScreen(pts[0].x, pts[0].y, vw, vh);
    const r = Math.max(8, s.width * camera.zoom * 0.5 + 4);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = haloWidth;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = coreWidth;
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  const p0 = camera.worldToScreen(pts[0].x, pts[0].y, vw, vh);
  ctx.moveTo(p0.x, p0.y);
  for (let i = 1; i < pts.length; i++) {
    const p = camera.worldToScreen(pts[i].x, pts[i].y, vw, vh);
    ctx.lineTo(p.x, p.y);
  }
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.lineWidth = haloWidth;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = coreWidth;
  ctx.stroke();
  ctx.restore();
}
