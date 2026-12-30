// Stroke validation, storage, tile queries, undo, and moderation remove/restore.

import { toBase64, validateAndDecodeStroke } from '../public/shared/codec.js';
import { commitBudget, evaluateBudget, getBudgetSnapshot, refundBudgetInk } from './budget.js';
import { checkScheduledClose, formatCanvas } from './canvases.js';
import { extractTileEchoes } from './echoes.js';
import { flagCodeFromRow } from './safety.js';

export { extractTileEchoes };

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
  let payloadJsons = null;
  let hiddenRows;
  let preformatted = false;
  if (dbCtx.spatial) {
    const res = dbCtx.spatial.query(canvas, minx, maxx, miny, maxy, minExtent, limits.TILE_MAX_STROKES, 64, z);
    metaRows = res.visibleMeta;
    payloadRows = res.payloads;
    payloadJsons = res.payloadJsons || null;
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
    payloadJsons,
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
