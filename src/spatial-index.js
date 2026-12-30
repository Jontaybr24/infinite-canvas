// Per-canvas in-memory extent-sorted TypedArray spatial index & pre-encoded tile response cache.

import { flagCodeFromRow } from './safety.js';

const MAX_INDEXED_CANVASES = 2;
const PENDING_MERGE_THRESHOLD = 256;
const MAX_RESP_CACHE_BYTES = 12 * 1024 * 1024;
const MAX_PAYLOAD_CACHE = 8000;
const PK_CHUNK_SIZE = 500;

function formatRowToPublic(row) {
  const ptsB64 = typeof row.pts === 'string'
    ? row.pts
    : Buffer.from(row.pts.buffer, row.pts.byteOffset, row.pts.byteLength).toString('base64');
  const out = {
    id: row.id,
    seq: row.id,
    brush: row.brush,
    color: row.color,
    opacity: row.opacity,
    width: row.width,
    seed: row.seed,
    ox: row.ox,
    oy: row.oy,
    q: row.q,
    pts: ptsB64,
  };
  if (row.created_at != null) out.t = row.created_at;
  const f = flagCodeFromRow(row);
  if (f > 0) out.f = f;
  return out;
}

function colorLightnessByte(hex) {
  if (typeof hex !== 'string' || hex.length !== 7 || hex[0] !== '#') return 35;
  const n = Number.parseInt(hex.slice(1), 16);
  if (!Number.isFinite(n)) return 35;
  const r = ((n >>> 16) & 255) / 255;
  const g = ((n >>> 8) & 255) / 255;
  const b = (n & 255) / 255;
  // Fast perceptual lightness approximation (matches OKLCH L within ~0.04)
  const rl = r <= 0.04045 ? r / 12.92 : ((r + 0.055) / 1.055) ** 2.4;
  const gl = g <= 0.04045 ? g / 12.92 : ((g + 0.055) / 1.055) ** 2.4;
  const bl = b <= 0.04045 ? b / 12.92 : ((b + 0.055) / 1.055) ** 2.4;
  const y = 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
  return Math.max(0, Math.min(255, Math.round(Math.cbrt(Math.max(0, y)) * 255)));
}

function findFirstBelowExtent(extents, minExtent) {
  let lo = 0;
  let hi = extents.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (extents[mid] >= minExtent) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function createSpatialManager(db, stmts) {
  const indices = new Map(); // canvasId -> index
  const respCache = new Map(); // key -> { cid, rev, minx, maxx, miny, maxy, jsonBuf, gzBuf, bytes }
  const payloadCache = new Map(); // strokeId -> pre-formatted public stroke object
  let respBytes = 0;

  function cachePayload(pub) {
    if (payloadCache.has(pub.id)) payloadCache.delete(pub.id);
    payloadCache.set(pub.id, pub);
    while (payloadCache.size > MAX_PAYLOAD_CACHE) {
      const oldest = payloadCache.keys().next().value;
      payloadCache.delete(oldest);
    }
  }

  // Prepare chunked PK fetch statements lazily
  const chunkStmts = new Map();
  function getChunkStmt(len) {
    let s = chunkStmts.get(len);
    if (!s) {
      const ph = new Array(len).fill('?').join(',');
      s = db.prepare(`
        SELECT id, brush, color, opacity, width, seed, ox, oy, q, pts, created_at, flag, flag_override
        FROM strokes
        WHERE id IN (${ph})
      `);
      chunkStmts.set(len, s);
    }
    return s;
  }

  function buildIndex(canvas) {
    const rows = stmts.loadCanvasSpatial.all(canvas.id);
    const n = rows.length;
    const ids = new Int32Array(n);
    const minx = new Float64Array(n);
    const maxx = new Float64Array(n);
    const miny = new Float64Array(n);
    const maxy = new Float64Array(n);
    const extent = new Float32Array(n);
    const width = new Float32Array(n);
    const q = new Float32Array(n);
    const luma = new Uint8Array(n);
    const flag = new Uint8Array(n);
    let minQ = Infinity;
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      ids[i] = r.id;
      minx[i] = r.minx;
      maxx[i] = r.maxx;
      miny[i] = r.miny;
      maxy[i] = r.maxy;
      extent[i] = r.extent;
      width[i] = r.width;
      q[i] = r.q;
      if (r.q < minQ) minQ = r.q;
      luma[i] = colorLightnessByte(r.color);
      flag[i] = flagCodeFromRow(r);
    }
    const idx = {
      canvasId: canvas.id,
      strokeCount: canvas.stroke_count,
      rev: canvas.rev,
      ids,
      minx,
      maxx,
      miny,
      maxy,
      extent,
      width,
      q,
      luma,
      flag,
      minQ,
      pending: [],
      removedIds: new Set(),
      coverCache: new Map(), // macroStrokeId -> { fineZ, fineL } | null
    };
    indices.delete(canvas.id);
    indices.set(canvas.id, idx);
    while (indices.size > MAX_INDEXED_CANVASES) {
      const oldest = indices.keys().next().value;
      indices.delete(oldest);
    }
    return idx;
  }

  function getIndex(canvas) {
    const idx = indices.get(canvas.id);
    if (idx && idx.strokeCount === canvas.stroke_count && idx.rev === canvas.rev) {
      indices.delete(canvas.id);
      indices.set(canvas.id, idx);
      return idx;
    }
    return buildIndex(canvas);
  }

  function invalidateRespForBox(canvasId, box) {
    if (respCache.size === 0) return;
    for (const [k, entry] of respCache) {
      if (entry.cid !== canvasId) continue;
      if (!box || (entry.maxx >= box.minx && entry.minx <= box.maxx
        && entry.maxy >= box.miny && entry.miny <= box.maxy)) {
        respCache.delete(k);
        respBytes = Math.max(0, respBytes - entry.bytes);
      }
    }
  }

  function onAddStroke(canvasId, stroke, bbox, updatedCanvas) {
    invalidateRespForBox(canvasId, bbox);
    cachePayload(stroke);
    const idx = indices.get(canvasId);
    if (!idx) return;
    idx.strokeCount = updatedCanvas.strokeCount;
    idx.rev = updatedCanvas.rev ?? idx.rev;
    idx.removedIds.delete(stroke.id);
    idx.coverCache.clear();
    if (stroke.q < idx.minQ) idx.minQ = stroke.q;
    idx.pending.push({
      id: stroke.id,
      minx: bbox.minx,
      maxx: bbox.maxx,
      miny: bbox.miny,
      maxy: bbox.maxy,
      extent: Math.max(bbox.maxx - bbox.minx, bbox.maxy - bbox.miny),
      width: stroke.width,
      q: stroke.q,
      luma: colorLightnessByte(stroke.color),
      flag: stroke.f || 0,
    });
    if (idx.pending.length >= PENDING_MERGE_THRESHOLD) {
      indices.delete(canvasId);
    }
  }

  function onRemoveStrokes(canvasId, ids, bboxes, updatedCanvas) {
    if (bboxes && bboxes.length > 0) {
      for (const b of bboxes) invalidateRespForBox(canvasId, b);
    } else {
      invalidateRespForBox(canvasId, null);
    }
    for (const id of ids) payloadCache.delete(id);
    const idx = indices.get(canvasId);
    if (!idx) return;
    idx.coverCache.clear();
    for (const id of ids) idx.removedIds.add(id);
    if (idx.pending.length > 0) {
      const idSet = new Set(ids);
      idx.pending = idx.pending.filter((p) => !idSet.has(p.id));
    }
    if (updatedCanvas) {
      idx.strokeCount = updatedCanvas.strokeCount;
      idx.rev = updatedCanvas.rev ?? (idx.rev + 1);
    }
  }

  function onRestoreStrokes(canvasId, restoredItems, updatedCanvas) {
    for (const item of restoredItems) invalidateRespForBox(canvasId, item.bbox);
    // Rebuild cleanly on next query when restoring
    indices.delete(canvasId);
    if (updatedCanvas) invalidateRespForBox(canvasId, null);
  }

  function onFlagsUpdated(canvasId, changes, newRev) {
    if (!changes || changes.length === 0) return;
    const changeMap = new Map();
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i];
      changeMap.set(c.id, c.f || 0);
      payloadCache.delete(c.id);
      if (c.bbox) invalidateRespForBox(canvasId, c.bbox);
    }
    const idx = indices.get(canvasId);
    if (!idx) return;
    const { ids, flag, pending } = idx;
    for (let i = 0; i < ids.length; i++) {
      const nextF = changeMap.get(ids[i]);
      if (nextF !== undefined) flag[i] = nextF;
    }
    for (let i = 0; i < pending.length; i++) {
      const nextF = changeMap.get(pending[i].id);
      if (nextF !== undefined) pending[i].flag = nextF;
    }
    if (Number.isInteger(newRev)) idx.rev = newRev;
  }

  function getMacroCoverMeta(idx, m) {
    if (idx.coverCache.has(m.id)) return idx.coverCache.get(m.id);
    const maxFineQ = m.q * 0.5; // fineDrawZ >= macroDrawZ + 1.0
    if (maxFineQ < idx.minQ) {
      idx.coverCache.set(m.id, null);
      return null;
    }
    const { ids, minx, maxx, miny, maxy, q, luma, removedIds, pending } = idx;
    const n = ids.length;
    const hasRemoved = removedIds.size > 0;
    const mId = m.id;
    const bx0 = m.minx;
    const bx1 = m.maxx;
    const by0 = m.miny;
    const by1 = m.maxy;
    let minFineQ = Infinity;
    let lumaSum = 0;
    let count = 0;

    for (let i = 0; i < n; i++) {
      if (ids[i] >= mId) continue;
      const fq = q[i];
      if (fq > maxFineQ) continue;
      if (maxx[i] < bx0 || minx[i] > bx1 || maxy[i] < by0 || miny[i] > by1) continue;
      if (hasRemoved && removedIds.has(ids[i])) continue;
      if (fq < minFineQ) minFineQ = fq;
      lumaSum += luma[i];
      count++;
    }
    for (let i = 0; i < pending.length; i++) {
      const p = pending[i];
      if (p.id >= mId || p.q > maxFineQ) continue;
      if (hasRemoved && removedIds.has(p.id)) continue;
      if (p.maxx < bx0 || p.minx > bx1 || p.maxy < by0 || p.miny > by1) continue;
      if (p.q < minFineQ) minFineQ = p.q;
      lumaSum += p.luma;
      count++;
    }

    const result = count > 0
      ? {
        fineZ: Number(Math.log2(1 / (8 * minFineQ)).toFixed(2)),
        fineL: Number(((lumaSum / count) / 255).toFixed(3)),
      }
      : null;
    if (idx.coverCache.size > 4096) idx.coverCache.clear();
    idx.coverCache.set(m.id, result);
    return result;
  }

  function query(canvas, qMinx, qMaxx, qMiny, qMaxy, minExtent, maxStrokes, hiddenLimit = 64, tileZ = 0) {
    const idx = getIndex(canvas);
    const { ids, minx, maxx, miny, maxy, extent, width, q, flag, removedIds, pending } = idx;
    const n = ids.length;
    const split = findFirstBelowExtent(extent, minExtent);
    const hasRemoved = removedIds.size > 0;
    const scale = 2 ** tileZ;
    const macroQMin = 1 / (8 * (2 ** (tileZ - 1.0)));

    const visibleMeta = [];
    for (let i = 0; i < split; i++) {
      if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) continue;
      const id = ids[i];
      if (hasRemoved && removedIds.has(id)) continue;
      visibleMeta.push({
        id,
        minx: minx[i],
        maxx: maxx[i],
        miny: miny[i],
        maxy: maxy[i],
        extent: extent[i],
        width: width[i],
        q: q[i],
        flag: flag[i],
      });
      if (visibleMeta.length >= maxStrokes) break;
    }

    const hiddenRows = [];
    for (let i = split; i < n; i++) {
      if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) continue;
      const id = ids[i];
      if (hasRemoved && removedIds.has(id)) continue;
      hiddenRows.push({
        id,
        minx: minx[i],
        maxx: maxx[i],
        miny: miny[i],
        maxy: maxy[i],
        extent: extent[i],
        q: q[i],
        flag: flag[i],
      });
      if (hiddenRows.length >= hiddenLimit) break;
    }

    if (pending.length > 0) {
      let addedVisible = false;
      for (let i = 0; i < pending.length; i++) {
        const p = pending[i];
        if (hasRemoved && removedIds.has(p.id)) continue;
        if (p.maxx < qMinx || p.minx > qMaxx || p.maxy < qMiny || p.miny > qMaxy) continue;
        if (p.extent >= minExtent) {
          visibleMeta.push(p);
          addedVisible = true;
        } else if (hiddenRows.length < hiddenLimit) {
          hiddenRows.push(p);
        }
      }
      if (addedVisible && visibleMeta.length > maxStrokes) {
        visibleMeta.sort((a, b) => b.extent - a.extent);
        visibleMeta.length = maxStrokes;
      }
    }

    visibleMeta.sort((a, b) => a.id - b.id);

    // Attach globally consistent cover metadata to any covering macro stroke in this tile
    const coverById = new Map();
    let macroChecked = 0;
    for (let i = 0; i < visibleMeta.length; i++) {
      const m = visibleMeta[i];
      if (m.q > macroQMin && m.width * scale >= 16) {
        if (macroChecked >= 24 && !idx.coverCache.has(m.id)) continue;
        macroChecked++;
        const cov = getMacroCoverMeta(idx, m);
        if (cov) coverById.set(m.id, cov);
      }
    }

    // Fetch only cache-missed stroke payloads from SQLite in chunked PK queries (ascending ID order)
    const missingIds = [];
    for (let i = 0; i < visibleMeta.length; i++) {
      const id = visibleMeta[i].id;
      if (!payloadCache.has(id)) missingIds.push(id);
    }
    for (let off = 0; off < missingIds.length; off += PK_CHUNK_SIZE) {
      const end = Math.min(missingIds.length, off + PK_CHUNK_SIZE);
      const len = end - off;
      const params = new Array(len);
      for (let j = 0; j < len; j++) params[j] = missingIds[off + j];
      const rows = getChunkStmt(len).all(...params);
      for (let j = 0; j < rows.length; j++) {
        cachePayload(formatRowToPublic(rows[j]));
      }
    }

    const payloads = new Array(visibleMeta.length);
    let pLen = 0;
    for (let i = 0; i < visibleMeta.length; i++) {
      const id = visibleMeta[i].id;
      const base = payloadCache.get(id);
      if (!base) continue;
      const cov = coverById.get(id);
      payloads[pLen++] = cov ? { ...base, cover: cov } : base;
    }
    payloads.length = pLen;

    return { visibleMeta, payloads, hiddenRows, preformatted: true };
  }

  function getCachedResponse(cid, rev, z, x, y) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const entry = respCache.get(key);
    if (!entry) return null;
    respCache.delete(key);
    respCache.set(key, entry);
    return entry;
  }

  function putCachedResponse(cid, rev, z, x, y, box, jsonBuf, gzBuf) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const bytes = jsonBuf.length + (gzBuf ? gzBuf.length : 0) + 128;
    if (bytes > MAX_RESP_CACHE_BYTES / 2) return;
    const prev = respCache.get(key);
    if (prev) {
      respCache.delete(key);
      respBytes = Math.max(0, respBytes - prev.bytes);
    }
    respCache.set(key, {
      cid, rev, minx: box.minx, maxx: box.maxx, miny: box.miny, maxy: box.maxy,
      jsonBuf, gzBuf, bytes,
    });
    respBytes += bytes;
    while (respBytes > MAX_RESP_CACHE_BYTES && respCache.size > 0) {
      const oldest = respCache.keys().next().value;
      const old = respCache.get(oldest);
      respCache.delete(oldest);
      respBytes = Math.max(0, respBytes - old.bytes);
    }
  }

  function clear() {
    indices.clear();
    respCache.clear();
    payloadCache.clear();
    respBytes = 0;
  }

  return {
    query,
    onAddStroke,
    onRemoveStrokes,
    onRestoreStrokes,
    onFlagsUpdated,
    getCachedResponse,
    putCachedResponse,
    clear,
  };
}
