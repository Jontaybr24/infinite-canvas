// Server-side flagged content & hate-symbol scanner reusing the exact client analyzer.

import { createStrokeStore, expandRelativePoints } from '../public/js/stroke-store.js';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';

const MAX_CACHED_CANVASES = 4;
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

function buildPreview(region, byId) {
  const strokes = [];
  const ids = region.strokeIds || [];
  const step = ids.length > MAX_PREVIEW_STROKES ? ids.length / MAX_PREVIEW_STROKES : 1;
  for (let i = 0; i < ids.length && strokes.length < MAX_PREVIEW_STROKES; i += step) {
    const rec = byId.get(ids[Math.floor(i)]);
    if (!rec) continue;
    const pts = expandRelativePoints(rec._relPts, rec.ox, rec.oy);
    if (pts.length === 0) continue;
    strokes.push({
      color: rec.color,
      width: Number(rec.width.toFixed(2)),
      opacity: Number((rec.opacity ?? 1).toFixed(2)),
      pts: samplePreviewPoints(pts),
    });
  }
  return strokes;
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

    const rows = dbCtx.stmts.loadCanvasAllActiveStrokes.all(canvas.id);
    const store = createStrokeStore();
    const byId = new Map();
    const records = new Array(rows.length);

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const rec = store.retain({
        id: r.id,
        seq: r.id,
        brush: r.brush,
        color: r.color,
        opacity: r.opacity,
        width: r.width,
        seed: r.seed,
        ox: r.ox,
        oy: r.oy,
        q: r.q,
        pts: Buffer.from(r.pts.buffer, r.pts.byteOffset, r.pts.byteLength).toString('base64'),
        t: r.created_at,
      });
      records[i] = rec;
      byId.set(rec.id, rec);
    }

    const regions = analyzeStrokesForNsfw(records);
    const items = [];
    let hateCount = 0;
    let nsfwCount = 0;

    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      const ids = Array.from(new Set(reg.strokeIds || []));
      if (ids.length === 0) continue;
      const category = reg.category === 'hate' ? 'hate' : 'nsfw';
      if (category === 'hate') hateCount++;
      else nsfwCount++;

      const cx = Number(((reg.minx + reg.maxx) * 0.5).toFixed(2));
      const cy = Number(((reg.miny + reg.maxy) * 0.5).toFixed(2));
      const z = computeViewZoom(reg.minx, reg.maxx, reg.miny, reg.maxy, limits);

      items.push({
        key: `${canvas.id}:${ids[0]}:${reg.reason}`,
        category,
        reason: reg.reason || 'flagged',
        score: Number((reg.score || 0).toFixed(2)),
        strokeIds: ids,
        strokeCount: ids.length,
        x: cx,
        y: cy,
        z,
        bbox: {
          minx: Number(reg.minx.toFixed(2)),
          maxx: Number(reg.maxx.toFixed(2)),
          miny: Number(reg.miny.toFixed(2)),
          maxy: Number(reg.maxy.toFixed(2)),
        },
        preview: buildPreview(reg, byId),
      });
    }

    items.sort((a, b) => {
      const ca = a.category === 'hate' ? 0 : 1;
      const cb = b.category === 'hate' ? 0 : 1;
      return (ca - cb) || (b.score - a.score) || (b.strokeIds[0] - a.strokeIds[0]);
    });

    store.clear();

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
