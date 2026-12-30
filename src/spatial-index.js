// Per-canvas in-memory extent-tiered spatial index & pre-encoded tile response cache.

import { flagCodeFromRow } from './safety.js';
import { buildTieredSpatialGrid, nextSeenStamp, visitTierBox } from './spatial-grid.js';

const MAX_INDEXED_STROKES = 400_000;
const MAX_INDEXED_SHEETS = 64;
const PENDING_MERGE_THRESHOLD = 256;
const MAX_RESP_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_PAYLOAD_CACHE = 12000;
const PK_CHUNK_SIZE = 500;
const GRID_MIN_STROKES = 2048;
const PREWARM_CHUNK_SIZE = 2000;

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
  const indices = new Map();
  const respCache = new Map();
  const payloadCache = new Map();
  let respBytes = 0;
  let indexedStrokes = 0;
  let totalBuilds = 0;
  const buildsByCanvas = new Map();

  function dropIndex(cid) {
    const existing = indices.get(cid);
    if (!existing) return;
    indices.delete(cid);
    indexedStrokes = Math.max(0, indexedStrokes - existing.ids.length);
  }

  function cachePayload(pub) {
    if (payloadCache.has(pub.id)) payloadCache.delete(pub.id);
    payloadCache.set(pub.id, { pub, json: JSON.stringify(pub) });
    while (payloadCache.size > MAX_PAYLOAD_CACHE) {
      const oldest = payloadCache.keys().next().value;
      payloadCache.delete(oldest);
    }
  }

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

  function installRowsAsIndex(canvas, rows) {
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
    const grid = n >= GRID_MIN_STROKES ? buildTieredSpatialGrid(n, minx, maxx, miny, maxy, extent, q) : null;
    const idx = {
      canvasId: canvas.id,
      strokeCount: canvas.stroke_count,
      rev: canvas.rev,
      ids, minx, maxx, miny, maxy, extent, width, q, luma, flag, minQ,
      grid,
      pending: [],
      removedIds: new Set(),
      coverCache: new Map(),
    };
    totalBuilds += 1;
    buildsByCanvas.set(canvas.id, (buildsByCanvas.get(canvas.id) || 0) + 1);
    dropIndex(canvas.id);
    indices.set(canvas.id, idx);
    indexedStrokes += n;
    while (indices.size > 1 && (indexedStrokes > MAX_INDEXED_STROKES || indices.size > MAX_INDEXED_SHEETS)) {
      const oldest = indices.keys().next().value;
      if (oldest === canvas.id) break;
      dropIndex(oldest);
    }
    return idx;
  }

  function buildIndex(canvas) {
    const rows = stmts.loadCanvasSpatial.all(canvas.id);
    return installRowsAsIndex(canvas, rows);
  }

  let prewarmAborted = false;
  async function prewarmCanvas(canvas) {
    if (!canvas || !stmts.loadCanvasSpatialChunk || prewarmAborted) return null;
    const existing = indices.get(canvas.id);
    if (existing && existing.strokeCount === canvas.stroke_count && existing.rev === canvas.rev) {
      return existing;
    }
    const cap = Math.max(256, Number(canvas.stroke_count || 0) + 128);
    let ids = new Int32Array(cap);
    let minx = new Float64Array(cap);
    let maxx = new Float64Array(cap);
    let miny = new Float64Array(cap);
    let maxy = new Float64Array(cap);
    let extent = new Float32Array(cap);
    let width = new Float32Array(cap);
    let q = new Float32Array(cap);
    let luma = new Uint8Array(cap);
    let flag = new Uint8Array(cap);
    let n = 0;
    let minQ = Infinity;

    const grow = (need) => {
      const nextCap = Math.max(need, ids.length * 2);
      const growArr = (Arr, cur) => { const a = new Arr(nextCap); a.set(cur); return a; };
      ids = growArr(Int32Array, ids);
      minx = growArr(Float64Array, minx);
      maxx = growArr(Float64Array, maxx);
      miny = growArr(Float64Array, miny);
      maxy = growArr(Float64Array, maxy);
      extent = growArr(Float32Array, extent);
      width = growArr(Float32Array, width);
      q = growArr(Float32Array, q);
      luma = growArr(Uint8Array, luma);
      flag = growArr(Uint8Array, flag);
    };

    let lastId = 0;
    while (!prewarmAborted) {
      let chunk;
      try {
        chunk = stmts.loadCanvasSpatialChunk.all(canvas.id, lastId, PREWARM_CHUNK_SIZE);
      } catch {
        return null;
      }
      if (!chunk || chunk.length === 0) break;
      if (n + chunk.length > ids.length) grow(n + chunk.length);
      for (let i = 0; i < chunk.length; i++) {
        const r = chunk[i];
        ids[n] = r.id;
        minx[n] = r.minx;
        maxx[n] = r.maxx;
        miny[n] = r.miny;
        maxy[n] = r.maxy;
        extent[n] = r.extent;
        width[n] = r.width;
        q[n] = r.q;
        if (r.q < minQ) minQ = r.q;
        luma[n] = colorLightnessByte(r.color);
        flag[n] = flagCodeFromRow(r);
        n++;
      }
      lastId = chunk[chunk.length - 1].id;
      if (chunk.length < PREWARM_CHUNK_SIZE) break;
      await new Promise((r) => setImmediate(r));
    }
    if (prewarmAborted) return null;
    let latest;
    try { latest = stmts.getCanvasById ? stmts.getCanvasById.get(canvas.id) : canvas; } catch { return null; }
    if (!latest || latest.stroke_count !== canvas.stroke_count || latest.rev !== canvas.rev) return null;
    if (indices.has(canvas.id)) {
      const cur = indices.get(canvas.id);
      if (cur.strokeCount === latest.stroke_count && cur.rev === latest.rev) return cur;
    }

    // Trim typed arrays to exact count; for >= GRID_MIN_STROKES the tiered grid itself handles extent ordering
    const sIds = ids.subarray(0, n);
    const sMinx = minx.subarray(0, n);
    const sMaxx = maxx.subarray(0, n);
    const sMiny = miny.subarray(0, n);
    const sMaxy = maxy.subarray(0, n);
    const sExtent = extent.subarray(0, n);
    const sWidth = width.subarray(0, n);
    const sQ = q.subarray(0, n);
    const sLuma = luma.subarray(0, n);
    const sFlag = flag.subarray(0, n);
    if (n < GRID_MIN_STROKES) return buildIndex(latest);

    await new Promise((r) => setImmediate(r));
    if (prewarmAborted) return null;
    const grid = buildTieredSpatialGrid(n, sMinx, sMaxx, sMiny, sMaxy, sExtent, sQ);
    const idx = {
      canvasId: latest.id,
      strokeCount: latest.stroke_count,
      rev: latest.rev,
      ids: sIds, minx: sMinx, maxx: sMaxx, miny: sMiny, maxy: sMaxy,
      extent: sExtent, width: sWidth, q: sQ, luma: sLuma, flag: sFlag, minQ,
      grid,
      pending: [],
      removedIds: new Set(),
      coverCache: new Map(),
    };
    totalBuilds += 1;
    buildsByCanvas.set(latest.id, (buildsByCanvas.get(latest.id) || 0) + 1);
    dropIndex(latest.id);
    indices.set(latest.id, idx);
    indexedStrokes += n;
    while (indices.size > 1 && (indexedStrokes > MAX_INDEXED_STROKES || indices.size > MAX_INDEXED_SHEETS)) {
      const oldest = indices.keys().next().value;
      if (oldest === latest.id) break;
      dropIndex(oldest);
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
      minx: bbox.minx, maxx: bbox.maxx, miny: bbox.miny, maxy: bbox.maxy,
      extent: Math.max(bbox.maxx - bbox.minx, bbox.maxy - bbox.miny),
      width: stroke.width, q: stroke.q,
      luma: colorLightnessByte(stroke.color),
      flag: stroke.f || 0,
    });
    if (idx.pending.length >= PENDING_MERGE_THRESHOLD) dropIndex(canvasId);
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
    dropIndex(canvasId);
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
    const maxFineQ = m.q * 0.5;
    if (maxFineQ < idx.minQ) {
      idx.coverCache.set(m.id, null);
      return null;
    }
    const { ids, minx, maxx, miny, maxy, q, luma, removedIds, pending, grid } = idx;
    const hasRemoved = removedIds.size > 0;
    const mId = m.id;
    const bx0 = m.minx; const bx1 = m.maxx; const by0 = m.miny; const by1 = m.maxy;
    let minFineQ = Infinity;
    let lumaSum = 0;
    let count = 0;
    let checked = 0;

    const inspectIdx = (i) => {
      if (++checked > 2048) return false;
      if (ids[i] >= mId) return true;
      const fq = q[i];
      if (fq > maxFineQ) return true;
      if (maxx[i] < bx0 || minx[i] > bx1 || maxy[i] < by0 || miny[i] > by1) return true;
      if (hasRemoved && removedIds.has(ids[i])) return true;
      if (fq < minFineQ) minFineQ = fq;
      lumaSum += luma[i];
      count++;
      return count < 64;
    };

    if (grid) {
      const stamp = nextSeenStamp(grid);
      for (let ti = grid.tiers.length - 1; ti >= 0 && checked <= 2048 && count < 64; ti--) {
        const grp = grid.tiers[ti];
        if (grp.minQ > maxFineQ) continue;
        visitTierBox(grid, grp, stamp, bx0, bx1, by0, by1, inspectIdx, { sampleOk: true });
      }
    } else {
      for (let i = 0; i < ids.length; i++) {
        if (inspectIdx(i) === false) break;
      }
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
    const { ids, minx, maxx, miny, maxy, extent, width, q, flag, removedIds, pending, grid } = idx;
    const n = ids.length;
    const hasRemoved = removedIds.size > 0;
    const scale = 2 ** tileZ;
    const macroQMin = 1 / (8 * (2 ** (tileZ - 1.0)));

    const visibleIdx = [];
    const hiddenRows = [];

    if (grid) {
      const stamp = nextSeenStamp(grid);
      const tiers = grid.tiers;
      for (let ti = 0; ti < tiers.length; ti++) {
        const grp = tiers[ti];
        const needVis = maxStrokes - visibleIdx.length;
        const canVisible = grp.maxExt >= minExtent && needVis > 0;
        const canHidden = grp.minExt < minExtent && hiddenRows.length < hiddenLimit;
        if (!canVisible && !canHidden) continue;

        const tierVis = canVisible ? [] : null;
        visitTierBox(grid, grp, stamp, qMinx, qMaxx, qMiny, qMaxy, (i) => {
          if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) return true;
          const id = ids[i];
          if (hasRemoved && removedIds.has(id)) return true;
          const ext = extent[i];
          if (ext >= minExtent) {
            if (tierVis) {
              tierVis.push(i);
              return 1;
            }
          } else if (hiddenRows.length < hiddenLimit) {
            hiddenRows.push({
              id, minx: minx[i], maxx: maxx[i], miny: miny[i], maxy: maxy[i],
              extent: ext, q: q[i], flag: flag[i],
            });
          }
          if (!tierVis && hiddenRows.length >= hiddenLimit) return false;
          return true;
        }, { sampleOk: !canVisible && canHidden, perCellCap: canVisible && !canHidden ? needVis : 0 });

        if (tierVis && tierVis.length > 0) {
          if (tierVis.length > needVis) {
            tierVis.sort((a, b) => (extent[b] - extent[a]) || (ids[a] - ids[b]));
            tierVis.length = needVis;
          }
          for (let k = 0; k < tierVis.length; k++) visibleIdx.push(tierVis[k]);
        }
      }
    } else {
      const split = findFirstBelowExtent(extent, minExtent);
      for (let i = 0; i < split; i++) {
        if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) continue;
        const id = ids[i];
        if (hasRemoved && removedIds.has(id)) continue;
        visibleIdx.push(i);
        if (visibleIdx.length >= maxStrokes) break;
      }
      for (let i = split; i < n; i++) {
        if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) continue;
        const id = ids[i];
        if (hasRemoved && removedIds.has(id)) continue;
        hiddenRows.push({
          id, minx: minx[i], maxx: maxx[i], miny: miny[i], maxy: maxy[i],
          extent: extent[i], q: q[i], flag: flag[i],
        });
        if (hiddenRows.length >= hiddenLimit) break;
      }
    }

    // Merge pending strokes only when present; otherwise stay zero-allocation on flat integer indices!
    let visibleIds;
    let visiblePending = null;
    if (pending.length > 0) {
      const pendVis = [];
      for (let i = 0; i < pending.length; i++) {
        const p = pending[i];
        if (hasRemoved && removedIds.has(p.id)) continue;
        if (p.maxx < qMinx || p.minx > qMaxx || p.maxy < qMiny || p.miny > qMaxy) continue;
        if (p.extent >= minExtent) {
          pendVis.push(p);
        } else if (hiddenRows.length < hiddenLimit) {
          hiddenRows.push(p);
        }
      }
      if (pendVis.length > 0) {
        const merged = new Array(visibleIdx.length + pendVis.length);
        for (let i = 0; i < visibleIdx.length; i++) {
          const k = visibleIdx[i];
          merged[i] = { id: ids[k], ext: extent[k], idx: k, p: null };
        }
        for (let i = 0; i < pendVis.length; i++) {
          merged[visibleIdx.length + i] = { id: pendVis[i].id, ext: pendVis[i].extent, idx: -1, p: pendVis[i] };
        }
        if (merged.length > maxStrokes) {
          merged.sort((a, b) => b.ext - a.ext);
          merged.length = maxStrokes;
        }
        merged.sort((a, b) => a.id - b.id);
        visibleIds = new Int32Array(merged.length);
        visiblePending = merged;
        for (let i = 0; i < merged.length; i++) visibleIds[i] = merged[i].id;
      }
    }

    if (!visiblePending) {
      visibleIdx.sort((a, b) => ids[a] - ids[b]);
      visibleIds = new Int32Array(visibleIdx.length);
      for (let i = 0; i < visibleIdx.length; i++) visibleIds[i] = ids[visibleIdx[i]];
    }

    const coverById = new Map();
    let macroChecked = 0;
    const visLen = visibleIds.length;
    let minVisQ = Infinity;
    let maxVisQ = 0;
    for (let i = 0; i < visLen; i++) {
      let mq, mw, mId, bx0, bx1, by0, by1;
      if (visiblePending) {
        const item = visiblePending[i];
        if (item.p) {
          mq = item.p.q; mw = item.p.width; mId = item.p.id;
          bx0 = item.p.minx; bx1 = item.p.maxx; by0 = item.p.miny; by1 = item.p.maxy;
        } else {
          const k = item.idx;
          mq = q[k]; mw = width[k]; mId = ids[k];
          bx0 = minx[k]; bx1 = maxx[k]; by0 = miny[k]; by1 = maxy[k];
        }
      } else {
        const k = visibleIdx[i];
        mq = q[k]; mw = width[k]; mId = ids[k];
        bx0 = minx[k]; bx1 = maxx[k]; by0 = miny[k]; by1 = maxy[k];
      }
      if (mq < minVisQ) minVisQ = mq;
      if (mq > maxVisQ) maxVisQ = mq;
      if (mq > macroQMin && mw * scale >= 16) {
        if (macroChecked >= 24 && !idx.coverCache.has(mId)) continue;
        macroChecked++;
        const cov = getMacroCoverMeta(idx, { id: mId, q: mq, minx: bx0, maxx: bx1, miny: by0, maxy: by1 });
        if (cov) coverById.set(mId, cov);
      }
    }

    // Only build visibleMeta objects for extractTileEchoes when scale contrast or hidden rows exist
    let visibleMeta;
    if (visLen > 0 && (maxVisQ >= minVisQ * 4 || hiddenRows.length > 0)) {
      visibleMeta = new Array(visLen);
      for (let i = 0; i < visLen; i++) {
        if (visiblePending && visiblePending[i].p) {
          visibleMeta[i] = visiblePending[i].p;
        } else {
          const k = visiblePending ? visiblePending[i].idx : visibleIdx[i];
          visibleMeta[i] = {
            id: ids[k], minx: minx[k], maxx: maxx[k], miny: miny[k], maxy: maxy[k],
            extent: extent[k], width: width[k], q: q[k], flag: flag[k],
          };
        }
      }
    } else {
      visibleMeta = [];
    }

    const missingIds = [];
    const hitByIndex = new Array(visLen);
    for (let i = 0; i < visLen; i++) {
      const id = visibleIds[i];
      const hit = payloadCache.get(id);
      if (hit) {
        hitByIndex[i] = hit;
      } else {
        missingIds.push(id);
      }
    }
    const fetchedById = missingIds.length > 0 ? new Map() : null;
    for (let off = 0; off < missingIds.length; off += PK_CHUNK_SIZE) {
      const end = Math.min(missingIds.length, off + PK_CHUNK_SIZE);
      const len = end - off;
      const params = new Array(len);
      for (let j = 0; j < len; j++) params[j] = missingIds[off + j];
      const rows = getChunkStmt(len).all(...params);
      for (let j = 0; j < rows.length; j++) {
        const pub = formatRowToPublic(rows[j]);
        const entry = { pub, json: JSON.stringify(pub) };
        if (payloadCache.has(pub.id)) payloadCache.delete(pub.id);
        payloadCache.set(pub.id, entry);
        while (payloadCache.size > MAX_PAYLOAD_CACHE) {
          payloadCache.delete(payloadCache.keys().next().value);
        }
        fetchedById.set(pub.id, entry);
      }
    }

    const payloads = new Array(visLen);
    const payloadJsons = new Array(visLen);
    let pLen = 0;
    for (let i = 0; i < visLen; i++) {
      const id = visibleIds[i];
      const entry = hitByIndex[i] || (fetchedById ? fetchedById.get(id) : null);
      if (!entry) continue;
      const cov = coverById.get(id);
      if (cov) {
        const merged = { ...entry.pub, cover: cov };
        payloads[pLen] = merged;
        payloadJsons[pLen] = `${entry.json.slice(0, -1)},"cover":${JSON.stringify(cov)}}`;
      } else {
        payloads[pLen] = entry.pub;
        payloadJsons[pLen] = entry.json;
      }
      pLen++;
    }
    payloads.length = pLen;
    payloadJsons.length = pLen;

    return { visibleMeta, payloads, payloadJsons, hiddenRows, preformatted: true };
  }

  function queryNeighborhoodIds(canvas, qMinx, qMaxx, qMiny, qMaxy, qMin, qMax, limit = 120, cx = null, cy = null) {
    if (!canvas || canvas.stroke_count < GRID_MIN_STROKES) return null;
    const idx = getIndex(canvas);
    const { ids, minx, maxx, miny, maxy, q, removedIds, pending, grid } = idx;
    const hasRemoved = removedIds.size > 0;
    const hasCenter = Number.isFinite(cx) && Number.isFinite(cy);
    const matched = [];
    const seenIds = new Set();

    const pushMatch = (id, x0, x1, y0, y1) => {
      if (seenIds.has(id)) return;
      seenIds.add(id);
      if (hasCenter) {
        const dx = (x0 + x1) * 0.5 - cx;
        const dy = (y0 + y1) * 0.5 - cy;
        matched.push({ id, d2: dx * dx + dy * dy });
      } else {
        matched.push({ id, d2: -id });
      }
    };

    const consider = (i) => {
      const sq = q[i];
      if (sq < qMin || sq > qMax) return true;
      if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) return true;
      const id = ids[i];
      if (hasRemoved && removedIds.has(id)) return true;
      pushMatch(id, minx[i], maxx[i], miny[i], maxy[i]);
      return true;
    };

    if (grid) {
      const stamp = nextSeenStamp(grid);
      const tiers = grid.tiers;
      for (let ti = 0; ti < tiers.length; ti++) {
        const grp = tiers[ti];
        if (grp.maxQ < qMin || grp.minQ > qMax) continue;
        visitTierBox(grid, grp, stamp, qMinx, qMaxx, qMiny, qMaxy, consider);
      }
    } else {
      for (let i = 0; i < ids.length; i++) consider(i);
    }

    for (let i = 0; i < pending.length; i++) {
      const p = pending[i];
      if (p.q < qMin || p.q > qMax) continue;
      if (hasRemoved && removedIds.has(p.id)) continue;
      if (p.maxx < qMinx || p.minx > qMaxx || p.maxy < qMiny || p.miny > qMaxy) continue;
      pushMatch(p.id, p.minx, p.maxx, p.miny, p.maxy);
    }

    if (matched.length > limit) {
      matched.sort((a, b) => a.d2 - b.d2);
      matched.length = limit;
    }
    const out = new Array(matched.length);
    for (let i = 0; i < matched.length; i++) out[i] = matched[i].id;
    return out;
  }

  function getCachedResponse(cid, rev, z, x, y) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const entry = respCache.get(key);
    if (!entry) return null;
    respCache.delete(key);
    respCache.set(key, entry);
    return entry;
  }

  function putCachedResponse(cid, rev, z, x, y, box, jsonBuf, gzBuf, brBuf = null) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const bytes = jsonBuf.length + (gzBuf ? gzBuf.length : 0) + (brBuf ? brBuf.length : 0) + 128;
    if (bytes > MAX_RESP_CACHE_BYTES / 2) return;
    const prev = respCache.get(key);
    if (prev) {
      respCache.delete(key);
      respBytes = Math.max(0, respBytes - prev.bytes);
    }
    respCache.set(key, {
      cid, rev, minx: box.minx, maxx: box.maxx, miny: box.miny, maxy: box.maxy,
      jsonBuf, gzBuf, brBuf, bytes,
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
    prewarmAborted = true;
    indices.clear();
    respCache.clear();
    payloadCache.clear();
    respBytes = 0;
    indexedStrokes = 0;
  }

  function getStats() {
    return {
      totalBuilds,
      indexedSheets: indices.size,
      indexedStrokes,
      buildsFor: (cid) => buildsByCanvas.get(cid) || 0,
    };
  }

  return {
    query,
    queryNeighborhoodIds,
    prewarmCanvas,
    onAddStroke,
    onRemoveStrokes,
    onRestoreStrokes,
    onFlagsUpdated,
    getCachedResponse,
    putCachedResponse,
    getStats,
    clear,
  };
}
