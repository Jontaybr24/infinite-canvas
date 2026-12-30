// Stroke validation, storage, tile queries, undo, and moderation remove/restore.

import { drawZoomFromQ, toBase64, validateAndDecodeStroke } from '../public/shared/codec.js';
import { commitBudget, evaluateBudget, getBudgetSnapshot, refundBudgetInk } from './budget.js';
import { checkScheduledClose, formatCanvas } from './canvases.js';
import { flagCodeFromRow } from './safety.js';

export function formatPublicStroke(row) {
  let ptsB64;
  if (typeof row.pts === 'string') {
    ptsB64 = row.pts;
  } else if (row.pts instanceof Uint8Array) {
    ptsB64 = Buffer.from(row.pts.buffer, row.pts.byteOffset, row.pts.byteLength).toString('base64');
  } else {
    ptsB64 = toBase64(row.pts);
  }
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
  if (row.cover) out.cover = row.cover;
  return out;
}

export function addStroke(dbCtx, opts) {
  const { canvasId, sessionId, ipKey, isMaster, payload, nowMs, config, rateLimiter } = opts;
  const limits = config.limits;

  if (!isMaster && rateLimiter) {
    const rate = rateLimiter.consume(sessionId, ipKey, nowMs);
    if (!rate.ok) {
      const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits);
      return { ok: false, status: 429, reason: 'rate', retryAfter: rate.retryAfter, me };
    }
  }

  let parsed;
  try {
    parsed = validateAndDecodeStroke(payload, limits);
  } catch (err) {
    return { ok: false, status: err.status || 400, error: err.message };
  }

  let startedAt = null;
  if (payload.startedAt !== undefined && payload.startedAt !== null) {
    if (typeof payload.startedAt !== 'number' || !Number.isFinite(payload.startedAt)) {
      return { ok: false, status: 400, error: 'Invalid startedAt' };
    }
    if (nowMs - payload.startedAt > limits.STROKE_MAX_DURATION_MS) {
      return { ok: false, status: 400, error: 'Stroke duration exceeded' };
    }
    startedAt = Math.min(nowMs, Math.floor(payload.startedAt));
  }

  const scheduledClosed = checkScheduledClose(dbCtx, nowMs, limits);

  const txResult = dbCtx.tx(() => {
    const canvas = dbCtx.stmts.getCanvasById.get(canvasId);
    if (!canvas) {
      return { ok: false, status: 404, error: 'Canvas not found' };
    }

    let allowed = canvas.state === 'open';
    if (!allowed && canvas.state === 'closed' && canvas.close_reason === 'scheduled'
      && canvas.closes_at != null && startedAt != null
      && startedAt < canvas.closes_at
      && nowMs <= canvas.closes_at + limits.SCHEDULE_GRACE_MS) {
      const otherOpen = dbCtx.stmts.getOpenCanvas.get();
      if (!otherOpen) allowed = true;
    }

    if (!allowed) {
      return {
        ok: false,
        status: 409,
        reason: 'closed',
        error: 'Canvas is closed',
        scheduledClosed,
      };
    }

    let budgetPlan = null;
    if (!isMaster) {
      const evalRes = evaluateBudget(
        dbCtx,
        sessionId,
        ipKey,
        parsed.ink,
        parsed.bytes,
        nowMs,
        limits,
      );
      if (!evalRes.ok) {
        const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, false, limits);
        return {
          ok: false,
          status: 429,
          reason: evalRes.reason,
          retryAfter: evalRes.retryAfter,
          me,
          scheduledClosed,
        };
      }
      budgetPlan = evalRes;
    }

    if (canvas.bytes + parsed.bytes > canvas.max_bytes) {
      let fullClosed = null;
      if (canvas.state === 'open') {
        dbCtx.stmts.closeCanvas.run(nowMs, 'full', canvas.id);
        fullClosed = formatCanvas(dbCtx.stmts.getCanvasById.get(canvas.id), nowMs, limits);
      }
      return {
        ok: false,
        status: 409,
        reason: 'full',
        error: 'Canvas is full',
        closedCanvas: fullClosed,
        scheduledClosed,
      };
    }

    if (budgetPlan) commitBudget(dbCtx, budgetPlan);

    const ins = dbCtx.stmts.insertStroke.run(
      canvas.id,
      sessionId,
      ipKey,
      parsed.brush,
      parsed.color,
      parsed.opacity,
      parsed.width,
      parsed.seed,
      parsed.ox,
      parsed.oy,
      parsed.q,
      parsed.ptsBytes,
      parsed.extent,
      parsed.bytes,
      parsed.ink,
      nowMs,
    );
    const strokeId = Number(ins.lastInsertRowid);
    dbCtx.stmts.insertStrokeRt.run(
      strokeId,
      parsed.minx,
      parsed.maxx,
      parsed.miny,
      parsed.maxy,
      canvas.id,
    );
    dbCtx.stmts.addCanvasBytes.run(parsed.bytes, canvas.id);

    const updatedCanvasRow = dbCtx.stmts.getCanvasById.get(canvas.id);
    const updatedCanvas = formatCanvas(updatedCanvasRow, nowMs, limits);
    const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits);

    return {
      ok: true,
      status: 201,
      stroke: {
        id: strokeId,
        seq: strokeId,
        brush: parsed.brush,
        color: parsed.color,
        opacity: parsed.opacity,
        width: parsed.width,
        seed: parsed.seed,
        ox: parsed.ox,
        oy: parsed.oy,
        q: parsed.q,
        pts: parsed.ptsB64,
        t: nowMs,
      },
      bbox: { minx: parsed.minx, maxx: parsed.maxx, miny: parsed.miny, maxy: parsed.maxy },
      canvas: updatedCanvas,
      me,
      scheduledClosed,
    };
  });

  if (txResult.ok && dbCtx.spatial) {
    dbCtx.spatial.onAddStroke(canvasId, txResult.stroke, txResult.bbox, txResult.canvas);
  }
  return txResult;
}

function rowsOverlap(a, b) {
  return a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

// Spatial-grid O(N) buried-drawing detector (8x8 tile grid matching output clustering).
export function extractTileEchoes(visibleRows, hiddenRows, tileZ, tileWorld, tileOriginX = null, tileOriginY = null) {
  const vn = visibleRows.length;
  const hn = hiddenRows.length;
  if (vn === 0 && hn === 0) return [];

  let minQ = Infinity;
  let maxQ = 0;
  let baseX = tileOriginX;
  let baseY = tileOriginY;
  for (let i = 0; i < vn; i++) {
    const q = visibleRows[i].q;
    if (q < minQ) minQ = q;
    if (q > maxQ) maxQ = q;
  }
  for (let i = 0; i < hn; i++) {
    const q = hiddenRows[i].q;
    if (q < minQ) minQ = q;
    if (q > maxQ) maxQ = q;
  }

  const canHaveBuried = vn > 0 && maxQ >= minQ * 4;
  if (!canHaveBuried && hn === 0) return [];

  const cellSize = Math.max(1e-6, tileWorld / 8);
  const buckets = new Map();
  let grid = null;

  if (canHaveBuried) {
    if (baseX === null || baseY === null) {
      let gx0 = Infinity;
      let gy0 = Infinity;
      for (let i = 0; i < vn; i++) {
        if (visibleRows[i].minx < gx0) gx0 = visibleRows[i].minx;
        if (visibleRows[i].miny < gy0) gy0 = visibleRows[i].miny;
      }
      baseX = Number.isFinite(gx0) ? gx0 : 0;
      baseY = Number.isFinite(gy0) ? gy0 : 0;
    }

    // Collect potential covering macro strokes (q >= minQ * 4) into an 8x8 spatial grid
    const macroThreshold = minQ * 4;
    grid = new Array(64);
    for (let i = 0; i < vn; i++) {
      const m = visibleRows[i];
      if (m.q < macroThreshold) continue;
      const cx0 = Math.max(0, Math.min(7, Math.floor((m.minx - baseX) / cellSize)));
      const cx1 = Math.max(0, Math.min(7, Math.floor((m.maxx - baseX) / cellSize)));
      const cy0 = Math.max(0, Math.min(7, Math.floor((m.miny - baseY) / cellSize)));
      const cy1 = Math.max(0, Math.min(7, Math.floor((m.maxy - baseY) / cellSize)));
      for (let cy = cy0; cy <= cy1; cy++) {
        const rowOff = cy * 8;
        for (let cx = cx0; cx <= cx1; cx++) {
          const ci = rowOff + cx;
          let list = grid[ci];
          if (!list) {
            list = [];
            grid[ci] = list;
          }
          list.push(m);
        }
      }
    }
  }

  function addCandidate(r, buried, macroDrawZ) {
    const cx = (r.minx + r.maxx) * 0.5;
    const cy = (r.miny + r.maxy) * 0.5;
    const key = `${Math.floor(cx / cellSize)}:${Math.floor(cy / cellSize)}`;
    const drawZ = Math.log2(drawZoomFromQ(r.q));
    const desiredZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    const isFlagged = typeof r.flag === 'number' ? r.flag > 0 : flagCodeFromRow(r) > 0;
    let b = buckets.get(key);
    if (!b) {
      b = { sx: 0, sy: 0, count: 0, safeSx: 0, safeSy: 0, safeCount: 0, targetZ: desiredZ, buried, macroDrawZ };
      buckets.set(key, b);
    }
    b.sx += cx;
    b.sy += cy;
    b.count += 1;
    if (!isFlagged) {
      b.safeSx += cx;
      b.safeSy += cy;
      b.safeCount += 1;
    }
    if (desiredZ > b.targetZ) b.targetZ = desiredZ;
    if (buried) b.buried = true;
    if (macroDrawZ !== null && (b.macroDrawZ === null || macroDrawZ < b.macroDrawZ)) {
      b.macroDrawZ = macroDrawZ;
    }
  }

  function findCoveringMacroZ(s) {
    if (!grid) return null;
    const cx = Math.max(0, Math.min(7, Math.floor(((s.minx + s.maxx) * 0.5 - baseX) / cellSize)));
    const cy = Math.max(0, Math.min(7, Math.floor(((s.miny + s.maxy) * 0.5 - baseY) / cellSize)));
    const list = grid[cy * 8 + cx];
    if (!list) return null;
    const needQ = s.q * 4;
    let coverMacroZ = null;
    // list is in ascending id order; walk from newest macro downward
    for (let j = list.length - 1; j >= 0; j--) {
      const m = list[j];
      if (m.id <= s.id) break;
      if (m.q >= needQ && rowsOverlap(s, m)) {
        const mz = Math.log2(drawZoomFromQ(m.q));
        if (coverMacroZ === null || mz < coverMacroZ) coverMacroZ = mz;
      }
    }
    return coverMacroZ;
  }

  if (canHaveBuried) {
    const fineCeiling = maxQ * 0.25;
    for (let i = 0; i < vn; i++) {
      const s = visibleRows[i];
      if (s.q > fineCeiling) continue;
      const mz = findCoveringMacroZ(s);
      if (mz !== null) addCandidate(s, true, mz);
    }
  }

  for (let i = 0; i < hn; i++) {
    const s = hiddenRows[i];
    const mz = canHaveBuried ? findCoveringMacroZ(s) : null;
    addCandidate(s, mz !== null, mz);
  }

  if (buckets.size === 0) return [];
  return Array.from(buckets.values())
    .sort((a, b) => (Number(b.buried) - Number(a.buried)) || (b.count - a.count))
    .slice(0, 8)
    .map((b) => {
      const e = {
        x: b.sx / b.count,
        y: b.sy / b.count,
        targetZ: b.targetZ,
        count: b.count,
        buried: b.buried,
        macroDrawZ: b.macroDrawZ,
      };
      if (b.safeCount === 0) {
        e.safeCount = 0;
        e.nsfwOnly = true;
      } else if (b.safeCount < b.count) {
        e.safeCount = b.safeCount;
        e.sx = b.safeSx / b.safeCount;
        e.sy = b.safeSy / b.safeCount;
      }
      return e;
    });
}

export function queryTile(dbCtx, canvasId, z, x, y, limits) {
  if (!Number.isInteger(z) || z < limits.ZOOM_MIN_EXP || z > limits.ZOOM_MAX_EXP
    || !Number.isInteger(x) || !Number.isInteger(y)) {
    const err = new Error('Invalid tile coordinates');
    err.status = 400;
    throw err;
  }
  const canvas = dbCtx.stmts.getCanvasById.get(canvasId);
  if (!canvas) {
    const err = new Error('Canvas not found');
    err.status = 404;
    throw err;
  }
  const scale = 2 ** z;
  const tileWorld = limits.TILE_PX / scale;
  const minx = x * tileWorld;
  const maxx = (x + 1) * tileWorld;
  const miny = y * tileWorld;
  const maxy = (y + 1) * tileWorld;
  const minExtent = limits.TILE_MIN_EXTENT_PX / scale;

  let metaRows;
  let payloadRows;
  let hiddenRows;
  let preformatted = false;
  if (dbCtx.spatial) {
    const res = dbCtx.spatial.query(canvas, minx, maxx, miny, maxy, minExtent, limits.TILE_MAX_STROKES, 64, z);
    metaRows = res.visibleMeta;
    payloadRows = res.payloads;
    hiddenRows = res.hiddenRows;
    preformatted = Boolean(res.preformatted);
  } else {
    const rows = dbCtx.stmts.queryTile.all(
      canvasId, minx, maxx, miny, maxy, minExtent, limits.TILE_MAX_STROKES,
    );
    rows.sort((a, b) => a.id - b.id);
    metaRows = rows;
    payloadRows = rows;
    hiddenRows = dbCtx.stmts.queryTileHidden.all(canvasId, minx, maxx, miny, maxy, minExtent);
  }

  const echoes = extractTileEchoes(metaRows, hiddenRows, z, tileWorld, minx, miny);
  const complete = payloadRows.length < limits.TILE_MAX_STROKES && hiddenRows.length === 0;

  return {
    rev: canvas.rev,
    state: canvas.state,
    strokes: preformatted ? payloadRows : payloadRows.map(formatPublicStroke),
    echoes,
    complete,
  };
}

function undoStrokeTx(dbCtx, { strokeId, sessionId, isMaster = false, nowMs, limits }) {
  const scheduledClosed = checkScheduledClose(dbCtx, nowMs, limits);
  return dbCtx.tx(() => {
    const row = dbCtx.stmts.getStrokeWithBbox.get(strokeId);
    if (!row || row.removed_at != null) {
      return { ok: false, status: 404, error: 'Stroke not found', scheduledClosed };
    }
    if (row.session_id !== sessionId) {
      return { ok: false, status: 403, error: 'Not your stroke', scheduledClosed };
    }
    if (nowMs - row.created_at > limits.UNDO_WINDOW_MS) {
      return { ok: false, status: 403, error: 'Undo window expired', scheduledClosed };
    }
    const canvas = dbCtx.stmts.getCanvasById.get(row.canvas_id);
    if (!canvas || canvas.state !== 'open') {
      return { ok: false, status: 409, reason: 'closed', error: 'Canvas is closed', scheduledClosed };
    }
    const chg = dbCtx.stmts.markStrokeRemoved.run(nowMs, 'self', row.id);
    if (chg.changes === 0) {
      return { ok: false, status: 404, error: 'Stroke already removed', scheduledClosed };
    }
    dbCtx.stmts.subCanvasBytes.run(row.bytes, 1, row.canvas_id);
    refundBudgetInk(dbCtx, row.session_id, row.ip_key, row.ink, nowMs, limits);
    const updatedCanvas = formatCanvas(dbCtx.stmts.getCanvasById.get(row.canvas_id), nowMs, limits);
    const me = getBudgetSnapshot(dbCtx, row.session_id, row.ip_key, nowMs, isMaster, limits);
    return {
      ok: true,
      id: row.id,
      canvasId: row.canvas_id,
      q: row.q,
      bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
      canvas: updatedCanvas,
      me,
      scheduledClosed,
    };
  });
}

export function undoStroke(dbCtx, opts) {
  const res = undoStrokeTx(dbCtx, opts);
  if (res.ok && dbCtx.spatial) {
    dbCtx.spatial.onRemoveStrokes(res.canvasId, [res.id], [res.bbox], res.canvas);
  }
  return res;
}

function removeStrokesTx(dbCtx, { ids, canvasId, bySessionOf, nowMs, limits }) {
  return dbCtx.tx(() => {
    let targets = [];
    if (bySessionOf != null) {
      const seedRow = dbCtx.stmts.getStrokeById.get(Number(bySessionOf));
      if (!seedRow) return { ok: true, removed: [], canvases: [] };
      const targetCanvasId = canvasId != null ? Number(canvasId) : seedRow.canvas_id;
      targets = dbCtx.stmts.getStrokesBySession.all(targetCanvasId, seedRow.session_id);
    } else if (Array.isArray(ids)) {
      const seen = new Set();
      for (const rawId of ids) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || seen.has(id)) continue;
        seen.add(id);
        const row = dbCtx.stmts.getStrokeWithBbox.get(id);
        if (row && row.removed_at == null) targets.push(row);
      }
    } else {
      const err = new Error('Expected ids or bySessionOf');
      err.status = 400;
      throw err;
    }

    const byCanvas = new Map();
    const removed = [];
    for (const row of targets) {
      const chg = dbCtx.stmts.markStrokeRemoved.run(nowMs, 'master', row.id);
      if (chg.changes > 0) {
        removed.push({
          id: row.id,
          canvasId: row.canvas_id,
          q: row.q,
          bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
        });
        const agg = byCanvas.get(row.canvas_id) || { bytes: 0, count: 0 };
        agg.bytes += row.bytes;
        agg.count += 1;
        byCanvas.set(row.canvas_id, agg);
      }
    }

    const canvases = [];
    for (const [cid, agg] of byCanvas) {
      dbCtx.stmts.subCanvasBytes.run(agg.bytes, agg.count, cid);
      canvases.push(formatCanvas(dbCtx.stmts.getCanvasById.get(cid), nowMs, limits));
    }

    return { ok: true, removed, canvases };
  });
}

export function removeStrokes(dbCtx, opts) {
  const res = removeStrokesTx(dbCtx, opts);
  if (res.ok && res.removed.length > 0 && dbCtx.spatial) {
    const byCanvas = new Map();
    for (const r of res.removed) {
      let g = byCanvas.get(r.canvasId);
      if (!g) { g = { ids: [], bboxes: [] }; byCanvas.set(r.canvasId, g); }
      g.ids.push(r.id);
      g.bboxes.push(r.bbox);
    }
    const cMap = new Map(res.canvases.map((c) => [c.id, c]));
    for (const [cid, g] of byCanvas) {
      dbCtx.spatial.onRemoveStrokes(cid, g.ids, g.bboxes, cMap.get(cid));
    }
  }
  return res;
}

function restoreStrokesTx(dbCtx, { ids, nowMs, limits }) {
  if (!Array.isArray(ids)) {
    const err = new Error('Expected ids array');
    err.status = 400;
    throw err;
  }
  return dbCtx.tx(() => {
    const seen = new Set();
    const byCanvas = new Map();
    const restored = [];
    for (const rawId of ids) {
      const id = Number(rawId);
      if (!Number.isInteger(id) || seen.has(id)) continue;
      seen.add(id);
      const row = dbCtx.stmts.getStrokeWithBbox.get(id);
      if (!row || row.removed_at == null) continue;
      const chg = dbCtx.stmts.markStrokeRestored.run(id);
      if (chg.changes > 0) {
        restored.push({
          canvasId: row.canvas_id,
          q: row.q,
          stroke: formatPublicStroke(row),
          bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
        });
        const agg = byCanvas.get(row.canvas_id) || { bytes: 0, count: 0 };
        agg.bytes += row.bytes;
        agg.count += 1;
        byCanvas.set(row.canvas_id, agg);
      }
    }

    const canvases = [];
    for (const [cid, agg] of byCanvas) {
      dbCtx.stmts.addCanvasBytesRestore.run(agg.bytes, agg.count, cid);
      canvases.push(formatCanvas(dbCtx.stmts.getCanvasById.get(cid), nowMs, limits));
    }

    return { ok: true, restored, canvases };
  });
}

export function restoreStrokes(dbCtx, opts) {
  const res = restoreStrokesTx(dbCtx, opts);
  if (res.ok && res.restored.length > 0 && dbCtx.spatial) {
    const byCanvas = new Map();
    for (const r of res.restored) {
      let list = byCanvas.get(r.canvasId);
      if (!list) { list = []; byCanvas.set(r.canvasId, list); }
      list.push(r);
    }
    const cMap = new Map(res.canvases.map((c) => [c.id, c]));
    for (const [cid, list] of byCanvas) {
      dbCtx.spatial.onRestoreStrokes(cid, list, cMap.get(cid));
    }
  }
  return res;
}

export function countBySessionOf(dbCtx, canvasId, strokeId) {
  const row = dbCtx.stmts.getStrokeById.get(Number(strokeId));
  if (!row || row.canvas_id !== Number(canvasId)) return 0;
  const res = dbCtx.stmts.countStrokesBySession.get(Number(canvasId), row.session_id);
  return res ? Number(res.cnt) : 0;
}
