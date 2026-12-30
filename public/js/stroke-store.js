// Deduplicated, ref-counted compact stroke store with zero-alloc render scratch buffers.

import {
  decodePoints,
  decodeRelativeCompact,
  drawZoomFromQ,
  fromBase64,
  measurePoints,
} from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import { traceSmoothPath } from '../shared/brushes/rng.js';

const RECORD_OVERHEAD_BYTES = 160;
const TINY_BRUSH_ALPHA = Object.freeze({
  highlighter: 0.34,
  watercolor: 0.48,
  marker: 0.82,
  charcoal: 0.72,
  chalk: 0.65,
  pencil: 0.72,
  spray: 0.58,
  stipple: 0.68,
});
const localPool = [];
const localView = [];
const worldPool = [];
const worldView = [];

function ensurePoolSize(pool, n) {
  while (pool.length < n) {
    pool.push({ x: 0, y: 0, p: 0 });
  }
}

export function packRelativePoints(pts, ox, oy, q) {
  const n = pts.length;
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const dx = Math.abs(pts[i].x - ox);
    const dy = Math.abs(pts[i].y - oy);
    if (dx > maxAbs) maxAbs = dx;
    if (dy > maxAbs) maxAbs = dy;
  }
  const useFloat64 = !(q > 0) || maxAbs > 1e5 * q;
  const arr = useFloat64 ? new Float64Array(n * 3) : new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    arr[j] = pts[i].x - ox;
    arr[j + 1] = pts[i].y - oy;
    arr[j + 2] = pts[i].p;
  }
  return arr;
}

export function expandRelativePoints(relPts, ox, oy) {
  const n = relPts.length / 3;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 3;
    out[i] = {
      x: ox + relPts[j],
      y: oy + relPts[j + 1],
      p: relPts[j + 2],
    };
  }
  return out;
}

export function decodeStrokePoints(s) {
  if (s._pts) return s._pts;
  if (s._relPts) return expandRelativePoints(s._relPts, s.ox, s.oy);
  const bytes = s.ptsBytes || (typeof s.pts === 'string' ? fromBase64(s.pts) : s.pts);
  const pts = decodePoints(bytes, s.ox, s.oy, s.q);
  s._pts = pts;
  if (!s._bbox) {
    const reach = BRUSH_META_MAP[s.brush]?.reach ?? 0.8;
    s._bbox = measurePoints(pts, s.width, reach);
  }
  return pts;
}

export function toWorldScratch(stroke) {
  if (stroke._relPts) {
    const rel = stroke._relPts;
    const n = stroke._ptCount;
    const ox = stroke.ox;
    const oy = stroke.oy;
    ensurePoolSize(worldPool, n);
    worldView.length = n;
    for (let i = 0; i < n; i++) {
      const j = i * 3;
      const pt = worldPool[i];
      pt.x = ox + rel[j];
      pt.y = oy + rel[j + 1];
      pt.p = rel[j + 2];
      worldView[i] = pt;
    }
    return worldView;
  }
  return decodeStrokePoints(stroke);
}

export function drawStrokeIntoRect(ctx, stroke, originX, originY, scale, clipBounds = null) {
  let n;
  if (stroke._relPts) {
    const rel = stroke._relPts;
    n = stroke._ptCount;
    const baseDx = stroke.ox - originX;
    const baseDy = stroke.oy - originY;
    ensurePoolSize(localPool, n);
    localView.length = n;
    for (let i = 0; i < n; i++) {
      const j = i * 3;
      const pt = localPool[i];
      pt.x = (baseDx + rel[j]) * scale;
      pt.y = (baseDy + rel[j + 1]) * scale;
      pt.p = rel[j + 2];
      localView[i] = pt;
    }
  } else {
    const pts = decodeStrokePoints(stroke);
    n = pts.length;
    ensurePoolSize(localPool, n);
    localView.length = n;
    for (let i = 0; i < n; i++) {
      const pt = localPool[i];
      pt.x = (pts[i].x - originX) * scale;
      pt.y = (pts[i].y - originY) * scale;
      pt.p = pts[i].p;
      localView[i] = pt;
    }
  }

  let opacity = stroke.opacity;
  const extent = stroke._bbox ? stroke._bbox.extent : null;
  const screenExtent = extent != null ? extent * scale : Infinity;

  // Smooth LOD scale-in feathering: prevents tiny deeper-zoom drawings from popping in at 0.5 px
  if (clipBounds && screenExtent < 5.0 && stroke.q > 0 && drawZoomFromQ(stroke.q) > scale * 1.35) {
    const t = Math.max(0, Math.min(1, (screenExtent - 0.5) / 4.5));
    opacity *= Math.max(0.05, t * t * (3 - 2 * t));
  }

  const screenWidth = stroke.width * scale;

  // Zoomed-out or hairline strokes: clean curved fast path (zero sub-pixel stipple overhead;
  // full rich brush texture engages automatically as soon as strokes reach >= 6 px width on screen)
  const useFastPath = clipBounds && (
    screenExtent < 20.0
    || (screenWidth < 6.0 && stroke.brush !== 'dotted' && stroke.brush !== 'dashed' && stroke.brush !== 'neon')
  );
  if (useFastPath) {
    ctx.save();
    ctx.globalAlpha = opacity * (TINY_BRUSH_ALPHA[stroke.brush] ?? 1);
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(0.6, screenWidth);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceSmoothPath(ctx, localView);
    ctx.stroke();
    ctx.restore();
    return;
  }

  drawStrokeToCtx(
    ctx,
    localView,
    { color: stroke.color, opacity, width: screenWidth },
    stroke.brush,
    stroke.seed,
    clipBounds,
  );
}

function makeRecord(raw) {
  const reach = BRUSH_META_MAP[raw.brush]?.reach ?? 0.8;
  let relPts;
  let ptCount;
  let bbox;
  if (raw._relPts && raw._bbox) {
    relPts = raw._relPts;
    ptCount = raw._ptCount ?? (relPts.length / 3);
    bbox = raw._bbox;
  } else if (raw._pts) {
    const pts = raw._pts;
    ptCount = pts.length;
    bbox = raw._bbox || measurePoints(pts, raw.width, reach);
    relPts = packRelativePoints(pts, raw.ox, raw.oy, raw.q);
  } else {
    const dec = decodeRelativeCompact(raw.ptsBytes || raw.pts, raw.ox, raw.oy, raw.q, raw.width, reach);
    relPts = dec.relPts;
    ptCount = dec.count;
    bbox = raw._bbox || dec.bbox;
  }
  return {
    id: raw.id,
    seq: raw.seq ?? raw.id,
    brush: raw.brush,
    color: raw.color,
    opacity: raw.opacity,
    width: raw.width,
    seed: raw.seed,
    ox: raw.ox,
    oy: raw.oy,
    q: raw.q,
    t: raw.t ?? raw.createdAt ?? null,
    f: raw.f || 0,
    cover: raw.cover || null,
    _relPts: relPts,
    _ptCount: ptCount,
    _bbox: {
      minx: bbox.minx,
      maxx: bbox.maxx,
      miny: bbox.miny,
      maxy: bbox.maxy,
      extent: bbox.extent ?? Math.max(bbox.maxx - bbox.minx, bbox.maxy - bbox.miny),
    },
    _bytes: RECORD_OVERHEAD_BYTES + relPts.byteLength,
    _refs: 0,
  };
}

export function createStrokeStore() {
  const map = new Map(); // strokeId -> compact record
  let approxBytes = 0;
  let version = 0;

  function retain(rawStroke) {
    let rec = map.get(rawStroke.id);
    if (!rec) {
      rec = makeRecord(rawStroke);
      map.set(rec.id, rec);
      approxBytes += rec._bytes;
      version++;
    } else {
      if (rawStroke.f !== undefined) rec.f = rawStroke.f || 0;
      if (rawStroke.cover && (!rec.cover || rawStroke.cover.fineZ > rec.cover.fineZ)) {
        rec.cover = rawStroke.cover;
      }
    }
    rec._refs += 1;
    return rec;
  }

  function retainExisting(id) {
    const rec = map.get(id);
    if (!rec) return null;
    rec._refs += 1;
    return rec;
  }

  function release(id) {
    const rec = map.get(id);
    if (!rec) return;
    rec._refs -= 1;
    if (rec._refs <= 0) {
      map.delete(id);
      approxBytes = Math.max(0, approxBytes - rec._bytes);
      version++;
    }
  }

  function releaseList(ids) {
    if (!ids) return;
    for (let i = 0; i < ids.length; i++) {
      release(ids[i]);
    }
  }

  function get(id) {
    return map.get(id) || null;
  }

  function has(id) {
    return map.has(id);
  }

  function materializeAll() {
    const out = [];
    for (const rec of map.values()) {
      out.push({
        id: rec.id,
        seq: rec.seq,
        brush: rec.brush,
        color: rec.color,
        opacity: rec.opacity,
        width: rec.width,
        seed: rec.seed,
        ox: rec.ox,
        oy: rec.oy,
        q: rec.q,
        _bbox: rec._bbox,
        _pts: expandRelativePoints(rec._relPts, rec.ox, rec.oy),
      });
    }
    return out;
  }

  function updateFlags(updates) {
    if (!updates || updates.length === 0) return [];
    const changed = [];
    for (let i = 0; i < updates.length; i++) {
      const u = updates[i];
      const rec = map.get(u.id);
      if (!rec) continue;
      const nextF = u.f || 0;
      if ((rec.f || 0) !== nextF) {
        rec.f = nextF;
        changed.push(u.id);
      }
    }
    if (changed.length > 0) version++;
    return changed;
  }

  function clear() {
    map.clear();
    approxBytes = 0;
    version++;
  }

  function getStats() {
    return { count: map.size, approxBytes };
  }

  return {
    retain,
    retainExisting,
    release,
    releaseList,
    updateFlags,
    get,
    has,
    values: () => map.values(),
    getVersion: () => version,
    size: () => map.size,
    materializeAll,
    clear,
    getStats,
  };
}
