// Per-canvas in-memory extent-tiered spatial index & pre-encoded tile response cache.

import { flagCodeFromRow } from './safety.js';
import { buildTieredSpatialGrid, nextSeenStamp, visitTierBox } from './spatial-grid.js';

const MAX_INDEXED_STROKES = 500_000;
const MAX_INDEXED_SHEETS = 64;
const PENDING_MERGE_THRESHOLD = 256;
const MAX_RESP_CACHE_BYTES = 160 * 1024 * 1024;
const MAX_PAYLOAD_CACHE = 220_000;
const PK_CHUNK_SIZE = 500;
const GRID_MIN_STROKES = 2048;
const PREWARM_CHUNK_SIZE = 2000;

// Fast 3-point LOD simplification for sub-8px zoomed-out strokes (preserves curves, shrinks bytes 6-10x).
function writeZigZagVarint(out, n) {
  let u = n >= 0 ? n * 2 : (-n) * 2 - 1;
  while (u >= 0x80) {
    out.push((u & 0x7f) | 0x80);
    u = Math.floor(u / 128);
  }
  out.push(u & 0x7f);
}

function buildTinyPtsBuf(ptsBuf) {
  if (!ptsBuf || ptsBuf.length <= 14) return null;
  const len = ptsBuf.length;
  let off = 0;
  let ix = 0, iy = 0, ip = 0;
  let x0 = 0, y0 = 0, p0 = 128;
  let xm = 0, ym = 0, pm = 128;
  let count = 0;
  const midTarget = Math.max(1, (len / 6) | 0);
  let capturedMid = false;
  const readZigZag = () => {
    if (off >= len) return null;
    const b0 = ptsBuf[off];
    if (b0 < 0x80) {
      off++;
      return (b0 >>> 1) ^ -(b0 & 1);
    }
    let u = 0, shift = 0;
    while (off < len) {
      const b = ptsBuf[off++];
      u += (b & 0x7f) * (2 ** shift);
      if ((b & 0x80) === 0) return (u % 2 === 0) ? (u / 2) : -((u + 1) / 2);
      shift += 7;
      if (shift > 49) return null;
    }
    return null;
  };
  while (off < len) {
    const dx = readZigZag();
    const dy = readZigZag();
    const dp = readZigZag();
    if (dx === null || dy === null || dp === null) return null;
    ix += dx;
    iy += dy;
    ip += dp;
    if (count === 0) { x0 = ix; y0 = iy; p0 = ip; }
    else if (!capturedMid && count >= midTarget) { xm = ix; ym = iy; pm = ip; capturedMid = true; }
    count++;
  }
  if (count <= 3 || p0 < 0 || p0 > 255 || ip < 0 || ip > 255) return null;
  const out = [];
  writeZigZagVarint(out, x0);
  writeZigZagVarint(out, y0);
  writeZigZagVarint(out, p0);
  if (capturedMid && (xm !== ix || ym !== iy) && (xm !== x0 || ym !== y0)) {
    writeZigZagVarint(out, xm - x0);
    writeZigZagVarint(out, ym - y0);
    writeZigZagVarint(out, pm - p0);
    writeZigZagVarint(out, ix - xm);
    writeZigZagVarint(out, iy - ym);
    writeZigZagVarint(out, ip - pm);
  } else {
    writeZigZagVarint(out, ix - x0);
    writeZigZagVarint(out, iy - y0);
    writeZigZagVarint(out, ip - p0);
  }
  return new Uint8Array(out);
}

function formatRowToRaw(row) {
  const ptsBytes = row.pts instanceof Uint8Array
    ? row.pts
    : (typeof row.pts === 'string' ? Buffer.from(row.pts, 'base64') : new Uint8Array(0));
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
    ptsBytes,
  };
  if (row.created_at != null) out.t = row.created_at;
  const f = flagCodeFromRow(row);
  if (f > 0) out.f = f;
  return out;
}

function ensurePubEntry(entry) {
  if (!entry.pub) {
    const r = entry.raw;
    const pb = r.ptsBytes;
    const ptsB64 = Buffer.from(pb.buffer, pb.byteOffset, pb.byteLength).toString('base64');
    const pub = {
      id: r.id, seq: r.seq, brush: r.brush, color: r.color, opacity: r.opacity,
      width: r.width, seed: r.seed, ox: r.ox, oy: r.oy, q: r.q, pts: ptsB64,
    };
    if (r.t != null) pub.t = r.t;
    if (r.f) pub.f = r.f;
    entry.pub = pub;
  }
  return entry.pub;
}

function ensureTinyB64(entry) {
  if (entry.tinyPtsB64 === undefined) {
    entry.tinyPtsB64 = entry.tinyPtsBytes
      ? Buffer.from(entry.tinyPtsBytes.buffer, entry.tinyPtsBytes.byteOffset, entry.tinyPtsBytes.byteLength).toString('base64')
      : null;
  }
  return entry.tinyPtsB64;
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

  function cachePayload(pub, rawPtsBuf = null) {
    if (payloadCache.has(pub.id)) payloadCache.delete(pub.id);
    const ptsBytes = rawPtsBuf instanceof Uint8Array
      ? rawPtsBuf
      : (typeof pub.pts === 'string' ? Buffer.from(pub.pts, 'base64') : new Uint8Array(0));
    const raw = { ...pub, ptsBytes };
    delete raw.pts;
    const tinyPtsBytes = buildTinyPtsBuf(ptsBytes);
    payloadCache.set(pub.id, {
      raw,
      tinyRaw: tinyPtsBytes ? { ...raw, ptsBytes: tinyPtsBytes } : null,
      pub,
      json: null,
      tinyPtsBytes,
      tinyPtsB64: undefined,
    });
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
    if (n < GRID_MIN_STROKES) {
      // Small sheets still get indexed directly without blocking or sorting huge arrays
      const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => (sExtent[b] - sExtent[a]) || (sIds[a] - sIds[b]));
      const oIds = new Int32Array(n), oMinx = new Float64Array(n), oMaxx = new Float64Array(n);
      const oMiny = new Float64Array(n), oMaxy = new Float64Array(n), oExt = new Float32Array(n);
      const oW = new Float32Array(n), oQ = new Float32Array(n), oL = new Uint8Array(n), oF = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const k = order[i];
        oIds[i] = sIds[k]; oMinx[i] = sMinx[k]; oMaxx[i] = sMaxx[k]; oMiny[i] = sMiny[k]; oMaxy[i] = sMaxy[k];
        oExt[i] = sExtent[k]; oW[i] = sWidth[k]; oQ[i] = sQ[k]; oL[i] = sLuma[k]; oF[i] = sFlag[k];
      }
      const idxSmall = {
        canvasId: latest.id, strokeCount: latest.stroke_count, rev: latest.rev,
        ids: oIds, minx: oMinx, maxx: oMaxx, miny: oMiny, maxy: oMaxy,
        extent: oExt, width: oW, q: oQ, luma: oL, flag: oF, minQ,
        grid: null, pending: [], removedIds: new Set(), coverCache: new Map(),
      };
      totalBuilds += 1;
      buildsByCanvas.set(latest.id, (buildsByCanvas.get(latest.id) || 0) + 1);
      dropIndex(latest.id);
      indices.set(latest.id, idxSmall);
      indexedStrokes += n;
      return idxSmall;
    }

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
      if (++checked > 256) return false;
      if (ids[i] >= mId) return true;
      const fq = q[i];
      if (fq > maxFineQ) return true;
      if (maxx[i] < bx0 || minx[i] > bx1 || maxy[i] < by0 || miny[i] > by1) return true;
      if (hasRemoved && removedIds.has(ids[i])) return true;
      if (fq < minFineQ) minFineQ = fq;
      lumaSum += luma[i];
      count++;
      return count < 32;
    };

    if (grid) {
      const stamp = nextSeenStamp(grid);
      for (let ti = grid.tiers.length - 1; ti >= 0 && checked <= 256 && count < 32; ti--) {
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

  function query(canvas, qMinx, qMaxx, qMiny, qMaxy, minExtent, maxStrokes, hiddenLimit = 64, tileZ = 0, qOpts = null) {
    const binary = Boolean(qOpts && qOpts.binary);
    const compact = Boolean(qOpts && qOpts.compact);
    const skipEchoes = Boolean(qOpts && qOpts.skipEchoes);
    const skipCover = Boolean(qOpts && qOpts.skipCover);
    const idx = getIndex(canvas);
    const { ids, minx, maxx, miny, maxy, extent, width, q, flag, removedIds, pending, grid } = idx;
    const n = ids.length;
    const hasRemoved = removedIds.size > 0;
    const scale = 2 ** tileZ;
    const macroQMin = 1 / (8 * (2 ** (tileZ - 1.0)));
    const effHiddenLimit = skipEchoes ? 0 : hiddenLimit;

    const visibleIdx = [];
    const hiddenRows = [];
    let hasMoreHidden = false;

    if (grid) {
      const stamp = nextSeenStamp(grid);
      const tiers = grid.tiers;
      for (let ti = 0; ti < tiers.length; ti++) {
        const grp = tiers[ti];
        const needVis = maxStrokes - visibleIdx.length;
        const canVisible = grp.maxExt >= minExtent && needVis > 0;
        const canHidden = effHiddenLimit > 0 && grp.minExt < minExtent && hiddenRows.length < effHiddenLimit;
        if (!canVisible && !canHidden) continue;

        const tierVis = canVisible ? [] : null;
        const probeOpts = { sampleOk: !canVisible && canHidden, perCellCap: canVisible && !canHidden ? needVis : 0, saturated: false };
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
          } else if (hiddenRows.length < effHiddenLimit) {
            hiddenRows.push({
              id, minx: minx[i], maxx: maxx[i], miny: miny[i], maxy: maxy[i],
              extent: ext, q: q[i], flag: flag[i],
            });
          }
          if (!tierVis && hiddenRows.length >= effHiddenLimit) return false;
          return true;
        }, probeOpts);
        if (probeOpts.saturated) hasMoreHidden = true;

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
      if (effHiddenLimit > 0) {
        for (let i = split; i < n; i++) {
          if (maxx[i] < qMinx || minx[i] > qMaxx || maxy[i] < qMiny || miny[i] > qMaxy) continue;
          const id = ids[i];
          if (hasRemoved && removedIds.has(id)) continue;
          hiddenRows.push({
            id, minx: minx[i], maxx: maxx[i], miny: miny[i], maxy: maxy[i],
            extent: extent[i], q: q[i], flag: flag[i],
          });
          if (hiddenRows.length >= effHiddenLimit) break;
        }
      }
    }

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
        } else if (hiddenRows.length < effHiddenLimit) {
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
    const visExtents = (binary || compact) ? new Float32Array(visLen) : null;
    for (let i = 0; i < visLen; i++) {
      let mq, mw, mId, bx0, bx1, by0, by1, mExt;
      if (visiblePending) {
        const item = visiblePending[i];
        if (item.p) {
          mq = item.p.q; mw = item.p.width; mId = item.p.id; mExt = item.p.extent;
          bx0 = item.p.minx; bx1 = item.p.maxx; by0 = item.p.miny; by1 = item.p.maxy;
        } else {
          const k = item.idx;
          mq = q[k]; mw = width[k]; mId = ids[k]; mExt = extent[k];
          bx0 = minx[k]; bx1 = maxx[k]; by0 = miny[k]; by1 = maxy[k];
        }
      } else {
        const k = visibleIdx[i];
        mq = q[k]; mw = width[k]; mId = ids[k]; mExt = extent[k];
        bx0 = minx[k]; bx1 = maxx[k]; by0 = miny[k]; by1 = maxy[k];
      }
      if (visExtents) visExtents[i] = mExt;
      if (mq < minVisQ) minVisQ = mq;
      if (mq > maxVisQ) maxVisQ = mq;
      if (!skipCover && mq > macroQMin && mw * scale >= 16) {
        const cachedCov = idx.coverCache.get(mId);
        if (cachedCov !== undefined) {
          if (cachedCov) coverById.set(mId, cachedCov);
        } else if (macroChecked < 8) {
          macroChecked++;
          const cov = getMacroCoverMeta(idx, { id: mId, q: mq, minx: bx0, maxx: bx1, miny: by0, maxy: by1 });
          if (cov) coverById.set(mId, cov);
        }
      }
    }

    let visibleMeta;
    if (!skipEchoes && visLen > 0 && (maxVisQ >= minVisQ * 4 || hiddenRows.length > 0)) {
      const macroMinQ = minVisQ * 4;
      const fineMaxQ = maxVisQ * 0.25;
      visibleMeta = [];
      for (let i = 0; i < visLen; i++) {
        if (visiblePending && visiblePending[i].p) {
          const p = visiblePending[i].p;
          if (p.q >= macroMinQ || p.q <= fineMaxQ || hiddenRows.length > 0) visibleMeta.push(p);
        } else {
          const k = visiblePending ? visiblePending[i].idx : visibleIdx[i];
          const sq = q[k];
          if (sq >= macroMinQ || sq <= fineMaxQ || hiddenRows.length > 0) {
            visibleMeta.push({
              id: ids[k], minx: minx[k], maxx: maxx[k], miny: miny[k], maxy: maxy[k],
              extent: extent[k], width: width[k], q: sq, flag: flag[k],
            });
          }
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
        const r = rows[j];
        const raw = formatRowToRaw(r);
        const tinyPtsBytes = buildTinyPtsBuf(raw.ptsBytes);
        const entry = {
          raw,
          tinyRaw: tinyPtsBytes ? { ...raw, ptsBytes: tinyPtsBytes } : null,
          pub: null,
          json: null,
          tinyPtsBytes,
          tinyPtsB64: undefined,
        };
        if (payloadCache.has(raw.id)) payloadCache.delete(raw.id);
        payloadCache.set(raw.id, entry);
        while (payloadCache.size > MAX_PAYLOAD_CACHE) {
          payloadCache.delete(payloadCache.keys().next().value);
        }
        fetchedById.set(raw.id, entry);
      }
    }

    const payloads = new Array(visLen);
    const payloadJsons = (binary || compact) ? null : new Array(visLen);
    const tinyThreshold = 20.0 / scale;
    let pLen = 0;
    for (let i = 0; i < visLen; i++) {
      const id = visibleIds[i];
      const entry = hitByIndex[i] || (fetchedById ? fetchedById.get(id) : null);
      if (!entry) continue;
      const cov = coverById.get(id);
      if (binary) {
        const baseObj = (entry.tinyRaw !== null && visExtents[i] < tinyThreshold) ? entry.tinyRaw : entry.raw;
        payloads[pLen] = cov ? { ...baseObj, cover: cov } : baseObj;
      } else if (compact) {
        const pub = ensurePubEntry(entry);
        const tinyB64 = entry.tinyPtsBytes !== null && visExtents[i] < tinyThreshold ? ensureTinyB64(entry) : null;
        if (cov || tinyB64) {
          payloads[pLen] = {
            ...pub,
            ...(tinyB64 ? { pts: tinyB64 } : {}),
            ...(cov ? { cover: cov } : {}),
          };
        } else {
          payloads[pLen] = pub;
        }
      } else {
        const pub = ensurePubEntry(entry);
        if (entry.json === null) entry.json = JSON.stringify(pub);
        if (cov) {
          const merged = { ...pub, cover: cov };
          payloads[pLen] = merged;
          payloadJsons[pLen] = `${entry.json.slice(0, -1)},"cover":${JSON.stringify(cov)}}`;
        } else {
          payloads[pLen] = pub;
          payloadJsons[pLen] = entry.json;
        }
      }
      pLen++;
    }
    payloads.length = pLen;
    if (payloadJsons) payloadJsons.length = pLen;

    return {
      visibleMeta,
      payloads,
      payloadJsons,
      hiddenRows,
      incomplete: hasMoreHidden || visibleIds.length >= maxStrokes || hiddenRows.length > 0,
      preformatted: true,
    };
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

  // Single-pass deduplicated viewport tile-batch query: scans each extent tier ONCE for all
  // requested tiles with exact per-tile caps & hidden/completeness tracking (zero cross-tile
  // starvation and zero false complete=true flags!), then fetches missing SQLite payloads ONCE.
  function queryTileBatch(canvas, z, coords, limits) {
    const scale = 2 ** z;
    const tw = limits.TILE_PX / scale;
    const minExtent = limits.TILE_MIN_EXTENT_PX / scale;
    const maxPerTile = limits.TILE_MAX_STROKES;
    const tileBoxes = new Array(coords.length);
    for (let i = 0; i < coords.length; i++) {
      const x0 = coords[i].x * tw;
      const y0 = coords[i].y * tw;
      tileBoxes[i] = {
        x: coords[i].x, y: coords[i].y,
        x0, x1: x0 + tw, y0, y1: y0 + tw,
        visIdx: [], tierVis: [], vis: [], hidden: [],
        overflow: false, hasHidden: false, hasMoreHidden: false, complete: false,
      };
    }

    const idx = getIndex(canvas);
    const { ids, minx, maxx, miny, maxy, extent, width, q, flag, removedIds, pending, grid } = idx;
    const hasRemoved = removedIds.size > 0;
    const macroQMin = 1 / (8 * (2 ** (z - 1.0)));
    const HIDDEN_CAP = 32;

    if (grid) {
      const stamp = nextSeenStamp(grid);
      for (let ti = 0; ti < grid.tiers.length; ti++) {
        const grp = grid.tiers[ti];
        const tierCanVis = grp.maxExt >= minExtent;
        const tierCanHid = grp.minExt < minExtent;
        if (!tierCanVis && !tierCanHid) continue;

        const activeVis = [];
        const activeHid = [];
        let aMinx = Infinity, aMaxx = -Infinity, aMiny = Infinity, aMaxy = -Infinity;
        for (let t = 0; t < tileBoxes.length; t++) {
          const tb = tileBoxes[t];
          let active = false;
          if (tierCanVis && !tb.overflow && tb.visIdx.length < maxPerTile) {
            activeVis.push(tb);
            active = true;
          }
          if (tierCanHid && !tb.hasMoreHidden && tb.hidden.length < HIDDEN_CAP) {
            activeHid.push(tb);
            active = true;
          }
          if (active) {
            if (tb.x0 < aMinx) aMinx = tb.x0;
            if (tb.x1 > aMaxx) aMaxx = tb.x1;
            if (tb.y0 < aMiny) aMiny = tb.y0;
            if (tb.y1 > aMaxy) aMaxy = tb.y1;
          }
        }
        if (activeVis.length === 0 && activeHid.length === 0) continue;

        const wantVis = activeVis.length > 0;
        const wantHid = activeHid.length > 0;
        const probeOpts = {
          sampleOk: !wantVis && wantHid,
          perCellCap: 0,
          saturated: false,
          onSaturatedCell(cx0, cx1, cy0, cy1) {
            for (let t = 0; t < activeHid.length; t++) {
              const tb = activeHid[t];
              if (cx1 >= tb.x0 && cx0 <= tb.x1 && cy1 >= tb.y0 && cy0 <= tb.y1) {
                tb.hasMoreHidden = true;
              }
            }
          },
        };
        visitTierBox(grid, grp, stamp, aMinx, aMaxx, aMiny, aMaxy, (i) => {
          const sx0 = minx[i], sx1 = maxx[i], sy0 = miny[i], sy1 = maxy[i];
          if (sx1 < aMinx || sx0 > aMaxx || sy1 < aMiny || sy0 > aMaxy) return true;
          if (hasRemoved && removedIds.has(ids[i])) return true;
          if (extent[i] >= minExtent) {
            if (wantVis) {
              for (let t = 0; t < activeVis.length; t++) {
                const tb = activeVis[t];
                if (sx1 >= tb.x0 && sx0 <= tb.x1 && sy1 >= tb.y0 && sy0 <= tb.y1) {
                  tb.tierVis.push(i);
                }
              }
            }
          } else if (wantHid) {
            for (let t = 0; t < activeHid.length; t++) {
              const tb = activeHid[t];
              if (sx1 >= tb.x0 && sx0 <= tb.x1 && sy1 >= tb.y0 && sy0 <= tb.y1) {
                tb.hasHidden = true;
                if (tb.hidden.length < HIDDEN_CAP) {
                  tb.hidden.push({
                    id: ids[i], minx: sx0, maxx: sx1, miny: sy0, maxy: sy1,
                    extent: extent[i], q: q[i], flag: flag[i],
                  });
                }
              }
            }
          }
          return true;
        }, probeOpts);

        for (let t = 0; t < activeVis.length; t++) {
          const tb = activeVis[t];
          const tv = tb.tierVis;
          if (tv.length === 0) continue;
          const rem = maxPerTile - tb.visIdx.length;
          if (tv.length > rem) {
            tv.sort((a, b) => (extent[b] - extent[a]) || (ids[a] - ids[b]));
            tv.length = rem;
            tb.overflow = true;
          }
          for (let k = 0; k < tv.length; k++) tb.visIdx.push(tv[k]);
          tv.length = 0;
        }
      }
    } else {
      const split = findFirstBelowExtent(extent, minExtent);
      let uMinx = Infinity, uMaxx = -Infinity, uMiny = Infinity, uMaxy = -Infinity;
      for (let t = 0; t < tileBoxes.length; t++) {
        const tb = tileBoxes[t];
        if (tb.x0 < uMinx) uMinx = tb.x0;
        if (tb.x1 > uMaxx) uMaxx = tb.x1;
        if (tb.y0 < uMiny) uMiny = tb.y0;
        if (tb.y1 > uMaxy) uMaxy = tb.y1;
      }
      for (let i = 0; i < split; i++) {
        const sx0 = minx[i], sx1 = maxx[i], sy0 = miny[i], sy1 = maxy[i];
        if (sx1 < uMinx || sx0 > uMaxx || sy1 < uMiny || sy0 > uMaxy) continue;
        if (hasRemoved && removedIds.has(ids[i])) continue;
        for (let t = 0; t < tileBoxes.length; t++) {
          const tb = tileBoxes[t];
          if (sx1 >= tb.x0 && sx0 <= tb.x1 && sy1 >= tb.y0 && sy0 <= tb.y1) {
            if (tb.visIdx.length < maxPerTile) tb.visIdx.push(i);
            else tb.overflow = true;
          }
        }
      }
      for (let i = split; i < ids.length; i++) {
        const sx0 = minx[i], sx1 = maxx[i], sy0 = miny[i], sy1 = maxy[i];
        if (sx1 < uMinx || sx0 > uMaxx || sy1 < uMiny || sy0 > uMaxy) continue;
        if (hasRemoved && removedIds.has(ids[i])) continue;
        for (let t = 0; t < tileBoxes.length; t++) {
          const tb = tileBoxes[t];
          if (sx1 >= tb.x0 && sx0 <= tb.x1 && sy1 >= tb.y0 && sy0 <= tb.y1) {
            tb.hasHidden = true;
            if (tb.hidden.length < HIDDEN_CAP) {
              tb.hidden.push({
                id: ids[i], minx: sx0, maxx: sx1, miny: sy0, maxy: sy1,
                extent: extent[i], q: q[i], flag: flag[i],
              });
            }
          }
        }
      }
    }

    // Merge pending newly-added strokes per tile
    const pendingByTile = pending.length > 0 ? tileBoxes.map(() => []) : null;
    if (pending.length > 0) {
      for (let i = 0; i < pending.length; i++) {
        const p = pending[i];
        if (hasRemoved && removedIds.has(p.id)) continue;
        for (let t = 0; t < tileBoxes.length; t++) {
          const tb = tileBoxes[t];
          if (p.maxx < tb.x0 || p.minx > tb.x1 || p.maxy < tb.y0 || p.miny > tb.y1) continue;
          if (p.extent >= minExtent) {
            pendingByTile[t].push(p);
          } else {
            tb.hasHidden = true;
            if (tb.hidden.length < HIDDEN_CAP) tb.hidden.push(p);
          }
        }
      }
    }

    // Build deduplicated union of exact winning strokes across all tiles
    const itemById = new Map();
    const tileItemIds = new Array(tileBoxes.length);
    for (let t = 0; t < tileBoxes.length; t++) {
      const tb = tileBoxes[t];
      const pend = pendingByTile ? pendingByTile[t] : null;
      let merged;
      if (pend && pend.length > 0) {
        merged = new Array(tb.visIdx.length + pend.length);
        for (let j = 0; j < tb.visIdx.length; j++) {
          const k = tb.visIdx[j];
          merged[j] = {
            id: ids[k], minx: minx[k], maxx: maxx[k], miny: miny[k], maxy: maxy[k],
            extent: extent[k], width: width[k], q: q[k], flag: flag[k],
          };
        }
        for (let j = 0; j < pend.length; j++) merged[tb.visIdx.length + j] = pend[j];
        if (merged.length > maxPerTile) {
          merged.sort((a, b) => (b.extent - a.extent) || (a.id - b.id));
          merged.length = maxPerTile;
          tb.overflow = true;
        }
        merged.sort((a, b) => a.id - b.id);
      } else {
        tb.visIdx.sort((a, b) => ids[a] - ids[b]);
        merged = new Array(tb.visIdx.length);
        for (let j = 0; j < tb.visIdx.length; j++) {
          const k = tb.visIdx[j];
          merged[j] = {
            id: ids[k], minx: minx[k], maxx: maxx[k], miny: miny[k], maxy: maxy[k],
            extent: extent[k], width: width[k], q: q[k], flag: flag[k],
          };
        }
      }
      const idList = new Array(merged.length);
      for (let j = 0; j < merged.length; j++) {
        const it = merged[j];
        idList[j] = it.id;
        if (!itemById.has(it.id)) itemById.set(it.id, it);
      }
      tileItemIds[t] = idList;
      tb.complete = !tb.overflow && !tb.hasHidden && !tb.hasMoreHidden && idList.length < maxPerTile;
    }

    const items = Array.from(itemById.values()).sort((a, b) => a.id - b.id);

    // Fetch missing payloads ONCE for the entire deduplicated union!
    const missingIds = [];
    const hitByIndex = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const hit = payloadCache.get(items[i].id);
      if (hit) hitByIndex[i] = hit;
      else missingIds.push(items[i].id);
    }
    const fetchedById = missingIds.length > 0 ? new Map() : null;
    for (let off = 0; off < missingIds.length; off += PK_CHUNK_SIZE) {
      const end = Math.min(missingIds.length, off + PK_CHUNK_SIZE);
      const len = end - off;
      const params = new Array(len);
      for (let j = 0; j < len; j++) params[j] = missingIds[off + j];
      const rows = getChunkStmt(len).all(...params);
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j];
        const raw = formatRowToRaw(r);
        const tinyPtsBytes = buildTinyPtsBuf(raw.ptsBytes);
        const entry = {
          raw,
          tinyRaw: tinyPtsBytes ? { ...raw, ptsBytes: tinyPtsBytes } : null,
          pub: null, json: null, tinyPtsBytes, tinyPtsB64: undefined,
        };
        if (payloadCache.has(raw.id)) payloadCache.delete(raw.id);
        payloadCache.set(raw.id, entry);
        while (payloadCache.size > MAX_PAYLOAD_CACHE) payloadCache.delete(payloadCache.keys().next().value);
        fetchedById.set(raw.id, entry);
      }
    }

    const tinyThreshold = 20.0 / scale;
    const sharedStrokes = [];
    const sharedMeta = [];
    const sharedIdxById = new Map();
    let macroChecked = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const entry = hitByIndex[i] || (fetchedById ? fetchedById.get(it.id) : null);
      if (!entry) continue;
      let cov = null;
      if (it.q > macroQMin && it.width * scale >= 16) {
        const cachedCov = idx.coverCache.get(it.id);
        if (cachedCov !== undefined) {
          cov = cachedCov;
        } else if (macroChecked < 10) {
          macroChecked++;
          cov = getMacroCoverMeta(idx, it);
        }
      }
      const baseObj = (entry.tinyRaw !== null && it.extent < tinyThreshold) ? entry.tinyRaw : entry.raw;
      const sIdx = sharedStrokes.length;
      sharedStrokes.push(cov ? { ...baseObj, cover: cov } : baseObj);
      sharedMeta.push(it);
      sharedIdxById.set(it.id, sIdx);
    }

    for (let t = 0; t < tileBoxes.length; t++) {
      const tb = tileBoxes[t];
      const idList = tileItemIds[t];
      for (let j = 0; j < idList.length; j++) {
        const sIdx = sharedIdxById.get(idList[j]);
        if (sIdx !== undefined) tb.vis.push(sIdx);
      }
    }

    return { rev: canvas.rev, strokes: sharedStrokes, sharedMeta, tileBoxes, tw, maxPerTile };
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
    queryTileBatch,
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
