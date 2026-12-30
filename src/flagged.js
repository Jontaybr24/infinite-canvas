// Server-side Flagged & Hate Symbols review feed backed directly by saved server flags.

import { decodePoints, drawZoomFromQ } from '../public/shared/codec.js';

const MAX_CACHED_CANVASES = 6;
const MAX_PREVIEW_STROKES = 36;
const MAX_PREVIEW_PTS_PER_STROKE = 28;

function samplePreviewPoints(pts) {
  const n = pts.length;
  if (n <= MAX_PREVIEW_PTS_PER_STROKE) {
    return pts.map((p) => [Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  }
  const out = [];
  const step = (n - 1) / (MAX_PREVIEW_PTS_PER_STROKE - 1);
  for (let i = 0; i < MAX_PREVIEW_PTS_PER_STROKE; i++) {
    const p = pts[Math.round(i * step)];
    out.push([Number(p.x.toFixed(2)), Number(p.y.toFixed(2))]);
  }
  return out;
}

function computeViewZoom(minx, maxx, miny, maxy, limits) {
  const w = Math.max(1e-4, maxx - minx);
  const h = Math.max(1e-4, maxy - miny);
  const span = Math.max(w, h);
  const rawZ = Math.log2(260 / span);
  const minZ = limits ? limits.ZOOM_MIN_EXP : -12;
  const maxZ = limits ? limits.ZOOM_MAX_EXP : 12;
  return Number(Math.max(minZ, Math.min(maxZ, rawZ)).toFixed(3));
}

function groupFlaggedRows(rows) {
  const n = rows.length;
  if (n === 0) return [];
  const parent = new Int32Array(n);
  const drawZs = new Float64Array(n);
  const exts = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    parent[i] = i;
    drawZs[i] = Math.log2(drawZoomFromQ(rows[i].q));
    exts[i] = Math.max(rows[i].maxx - rows[i].minx, rows[i].maxy - rows[i].miny, rows[i].width || 1, 1e-4);
  }
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let i = 0; i < n; i++) {
    const a = rows[i];
    for (let j = i + 1; j < n; j++) {
      const b = rows[j];
      if (a.flag !== b.flag) continue;
      if (Math.abs(drawZs[i] - drawZs[j]) > 1.8) continue;
      const pad = Math.min(Math.max(exts[i], exts[j]) * 0.75, 160 * 8 * Math.max(a.q, b.q)) + Math.max(a.width, b.width) * 2;
      if (
        a.maxx + pad >= b.minx && a.minx - pad <= b.maxx
        && a.maxy + pad >= b.miny && a.miny - pad <= b.maxy
      ) {
        union(i, j);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) { g = []; groups.set(r, g); }
    g.push(rows[i]);
  }
  return Array.from(groups.values());
}

export function createFlaggedScanner(dbCtx, limits) {
  const cache = new Map(); // canvasId -> { rev, strokeCount, payload }

  function scanCanvas(canvasId) {
    const canvas = dbCtx.stmts.getCanvasById.get(canvasId);
    if (!canvas) {
      const err = new Error('Canvas not found');
      err.status = 404;
      throw err;
    }

    const cached = cache.get(canvas.id);
    if (cached && cached.rev === canvas.rev && cached.strokeCount === canvas.stroke_count) {
      cache.delete(canvas.id);
      cache.set(canvas.id, cached);
      return cached.payload;
    }

    const flaggedRows = dbCtx.stmts.loadFlaggedStrokes.all(canvas.id);
    const groups = groupFlaggedRows(flaggedRows);
    const items = [];
    let hateCount = 0;
    let nsfwCount = 0;

    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      let minx = Infinity;
      let maxx = -Infinity;
      let miny = Infinity;
      let maxy = -Infinity;
      let maxScore = 0;
      let category = 'nsfw';
      let reason = g[0].flag_reason || 'flagged';
      const strokeIds = [];

      for (let i = 0; i < g.length; i++) {
        const r = g[i];
        if (r.minx < minx) minx = r.minx;
        if (r.maxx > maxx) maxx = r.maxx;
        if (r.miny < miny) miny = r.miny;
        if (r.maxy > maxy) maxy = r.maxy;
        if (r.flag === 'hate') {
          category = 'hate';
          if (r.flag_reason === 'hate_symbol' || r.flag_reason === 'hate_text') reason = r.flag_reason;
        }
        if ((r.flag_score || 0) > maxScore) {
          maxScore = r.flag_score || 0;
          if (category !== 'hate' && r.flag_reason) reason = r.flag_reason;
        }
        strokeIds.push(r.id);
      }

      if (category === 'hate') hateCount++;
      else nsfwCount++;

      const preview = [];
      const step = g.length > MAX_PREVIEW_STROKES ? g.length / MAX_PREVIEW_STROKES : 1;
      for (let i = 0; i < g.length && preview.length < MAX_PREVIEW_STROKES; i += step) {
        const r = g[Math.floor(i)];
        try {
          const pts = decodePoints(r.pts, r.ox, r.oy, r.q);
          if (pts.length === 0) continue;
          preview.push({
            color: r.color,
            width: Number((r.width || 1).toFixed(2)),
            opacity: Number((r.opacity ?? 1).toFixed(2)),
            pts: samplePreviewPoints(pts),
          });
        } catch {
          // skip corrupt preview
        }
      }

      const cx = Number(((minx + maxx) * 0.5).toFixed(2));
      const cy = Number(((miny + maxy) * 0.5).toFixed(2));
      const z = computeViewZoom(minx, maxx, miny, maxy, limits);

      items.push({
        key: `${canvas.id}:${strokeIds[0]}:${reason}`,
        category,
        reason,
        score: Number((maxScore || 0.85).toFixed(2)),
        strokeIds,
        strokeCount: strokeIds.length,
        x: cx,
        y: cy,
        z,
        bbox: {
          minx: Number(minx.toFixed(2)),
          maxx: Number(maxx.toFixed(2)),
          miny: Number(miny.toFixed(2)),
          maxy: Number(maxy.toFixed(2)),
        },
        preview,
      });
    }

    items.sort((a, b) => {
      const ca = a.category === 'hate' ? 0 : 1;
      const cb = b.category === 'hate' ? 0 : 1;
      return (ca - cb) || (b.score - a.score) || (b.strokeIds[0] - a.strokeIds[0]);
    });

    const payload = {
      canvasId: canvas.id,
      canvasTitle: canvas.title,
      rev: canvas.rev,
      strokeCount: canvas.stroke_count,
      hateCount,
      nsfwCount,
      totalCount: items.length,
      items,
    };

    cache.delete(canvas.id);
    cache.set(canvas.id, { rev: canvas.rev, strokeCount: canvas.stroke_count, payload });
    while (cache.size > MAX_CACHED_CANVASES) {
      const oldest = cache.keys().next().value;
      cache.delete(oldest);
    }
    return payload;
  }

  function clear() {
    cache.clear();
  }

  return { scanCanvas, clear };
}
