// Stroke validation, storage, tile queries, undo, and moderation remove/restore.

import { toBase64, validateAndDecodeStroke } from '../public/shared/codec.js';
import { parseFaceKey, parseSpaceKey } from '../public/shared/solids.js';
import { commitBudget, evaluateBudget, getBudgetSnapshot, refundBudgetInk } from './budget.js';
import { checkScheduledClose, formatRootCanvas, resolveRootId } from './canvases.js';
import { extractTileEchoes } from './echoes.js';
import { flagCodeFromRow } from './safety.js';
import { attachViews, readSpacePart, saveSpacePart } from './space-strokes.js';

const MAX_CHILD_SHEETS_PER_ROOT = 56; // 50 faces and the 3D space of six shapes
const MAX_DIVE_ID = 2 ** 31 - 1;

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
  if (row.view) out.view = row.view;
  if (row.dive) out.dive = row.dive;
  return out;
}

export function addStroke(dbCtx, opts) {
  const {
    canvasId, sessionId, ipKey, painterKey = null, userId = null, authorName = null,
    isMaster, payload, nowMs, config, rateLimiter,
  } = opts;
  const limits = config.limits;

  if (!isMaster && rateLimiter) {
    const rate = rateLimiter.consume(sessionId, ipKey, nowMs);
    if (!rate.ok) {
      const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits);
      return { ok: false, status: 429, reason: 'rate', retryAfter: rate.retryAfter, me };
    }
  }

  let faceKeyStr = null;
  const inSpace = Boolean(payload && payload.view != null);
  if (payload && payload.face !== undefined && payload.face !== null && payload.face !== '') {
    const parsedFace = inSpace ? parseSpaceKey(payload.face) : parseFaceKey(payload.face);
    if (!parsedFace) {
      return { ok: false, status: 400, error: 'Invalid face key' };
    }
    faceKeyStr = parsedFace.key;
  } else if (inSpace) {
    return { ok: false, status: 400, error: 'Invalid face key' };
  }

  let parsed;
  let space = null;
  try {
    parsed = validateAndDecodeStroke(payload, limits);
    if (inSpace) {
      space = readSpacePart(payload.view, parsed, limits);
      parsed.bytes = space.bytes;
      parsed.ink = space.ink;
    }
  } catch (err) {
    return { ok: false, status: err.status || 400, error: err.message };
  }

  // Slices of one Z-Axis stroke share a number, so the shapes can show them as one line going inward
  const dive = payload.dive ?? null;
  if (dive !== null && (inSpace || !Number.isInteger(dive) || dive < 1 || dive > MAX_DIVE_ID)) {
    return { ok: false, status: 400, error: 'Invalid dive' };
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
    const root = dbCtx.stmts.getCanvasById.get(canvasId);
    if (!root || root.parent_id != null) {
      return { ok: false, status: 404, error: 'Canvas not found' };
    }

    let allowed = root.state === 'open';
    if (!allowed && root.state === 'closed' && root.close_reason === 'scheduled'
      && root.closes_at != null && startedAt != null
      && startedAt < root.closes_at
      && nowMs <= root.closes_at + limits.SCHEDULE_GRACE_MS) {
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

    const curTotalBytes = root.total_bytes != null ? root.total_bytes : root.bytes;
    if (curTotalBytes + parsed.bytes > root.max_bytes) {
      let fullClosed = null;
      if (root.state === 'open') {
        dbCtx.stmts.closeCanvas.run(nowMs, 'full', root.id, root.id);
        fullClosed = formatRootCanvas(dbCtx, dbCtx.stmts.getCanvasById.get(root.id), nowMs, limits);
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

    let sheet = root;
    let createdSheet = null;
    if (faceKeyStr) {
      sheet = dbCtx.stmts.getChildSheet.get(root.id, faceKeyStr);
      if (!sheet) {
        const childCnt = Number(dbCtx.stmts.countChildSheets.get(root.id)?.cnt || 0);
        if (childCnt >= MAX_CHILD_SHEETS_PER_ROOT) {
          return { ok: false, status: 409, error: 'Maximum face sheets reached', scheduledClosed };
        }
        const insSheet = dbCtx.stmts.insertChildSheet.run(
          root.title,
          root.state,
          root.started_at,
          root.closes_at,
          root.closed_at,
          root.close_reason,
          root.max_bytes,
          root.id,
          faceKeyStr,
        );
        sheet = dbCtx.stmts.getCanvasById.get(Number(insSheet.lastInsertRowid));
        createdSheet = { face: faceKeyStr, id: sheet.id };
      }
    }

    if (budgetPlan) commitBudget(dbCtx, budgetPlan);

    const ins = dbCtx.stmts.insertStrokeWithAuthor.run(
      sheet.id,
      sessionId,
      ipKey,
      painterKey || sessionId,
      userId,
      authorName,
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
      sheet.id,
    );
    if (space) saveSpacePart(dbCtx, strokeId, sheet.id, space);
    if (dive !== null) dbCtx.stmts.insertDive.run(strokeId, sheet.id, dive);
    dbCtx.stmts.addCanvasBytes.run(parsed.bytes, sheet.id);
    dbCtx.stmts.addRootTotals.run(parsed.bytes, 1, root.id);

    const updatedSheetRow = dbCtx.stmts.getCanvasById.get(sheet.id);
    const updatedRootRow = dbCtx.stmts.getCanvasById.get(root.id);
    const updatedCanvas = formatRootCanvas(dbCtx, updatedRootRow, nowMs, limits);
    const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits);

    return {
      ok: true,
      status: 201,
      canvasId: sheet.id,
      rootId: root.id,
      face: faceKeyStr,
      createdSheet,
      sheetMeta: { strokeCount: updatedSheetRow.stroke_count, rev: updatedSheetRow.rev },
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
        ...(space ? { view: space.view } : {}),
        ...(dive !== null ? { dive } : {}),
      },
      bbox: { minx: parsed.minx, maxx: parsed.maxx, miny: parsed.miny, maxy: parsed.maxy },
      canvas: updatedCanvas,
      me,
      scheduledClosed,
    };
  });

  if (txResult.ok && dbCtx.spatial) {
    dbCtx.spatial.onAddStroke(txResult.canvasId, txResult.stroke, txResult.bbox, txResult.sheetMeta);
  }
  return txResult;
}

export function queryTile(dbCtx, canvasId, z, x, y, limits, opts = null) {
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
  const minPx = (opts && opts.minScreenPx > 0) ? opts.minScreenPx : limits.TILE_MIN_EXTENT_PX;
  const maxStrokes = (opts && opts.maxStrokes > 0) ? Math.min(limits.TILE_MAX_STROKES, opts.maxStrokes) : limits.TILE_MAX_STROKES;
  const skipEchoes = Boolean(opts && opts.skipEchoes);
  const minExtent = minPx / scale;

  let metaRows;
  let payloadRows;
  let payloadJsons = null;
  let hiddenRows;
  let incomplete = false;
  let preformatted = false;
  if (dbCtx.spatial) {
    const res = dbCtx.spatial.query(
      canvas, minx, maxx, miny, maxy, minExtent, maxStrokes, 64, z,
      opts ? {
        binary: Boolean(opts.binary),
        compact: Boolean(opts.compact),
        skipEchoes,
        skipCover: Boolean(opts.skipCover),
      } : null,
    );
    metaRows = res.visibleMeta;
    payloadRows = res.payloads;
    payloadJsons = res.payloadJsons || null;
    hiddenRows = res.hiddenRows;
    incomplete = Boolean(res.incomplete);
    preformatted = Boolean(res.preformatted);
  } else {
    const rows = dbCtx.stmts.queryTile.all(
      canvasId, minx, maxx, miny, maxy, minExtent, maxStrokes,
    );
    rows.sort((a, b) => a.id - b.id);
    metaRows = rows;
    payloadRows = rows;
    hiddenRows = skipEchoes ? [] : dbCtx.stmts.queryTileHidden.all(canvasId, minx, maxx, miny, maxy, minExtent);
  }

  const echoes = skipEchoes ? [] : extractTileEchoes(metaRows, hiddenRows, z, tileWorld, minx, miny);
  const complete = !skipEchoes && !incomplete && payloadRows.length < maxStrokes && hiddenRows.length === 0;

  return {
    rev: canvas.rev,
    state: canvas.state,
    strokes: preformatted ? payloadRows : payloadRows.map(formatPublicStroke),
    payloadJsons,
    echoes,
    complete,
  };
}

// Strokes for one face of the turning solid. The hero face is the one the person came from or is about
// to land on: it is painted large, so it gets enough strokes to match the flat view.
export const FACE_SNAP_SIZES = Object.freeze({
  hero: Object.freeze({ px: 1024, maxStrokes: 3000, minPx: 1.2 }),
  side: Object.freeze({ px: 448, maxStrokes: 700, minPx: 2 }),
});

export function queryFaceSnap(dbCtx, canvasId, cx, cy, spanW, size = FACE_SNAP_SIZES.side) {
  const { px, maxStrokes, minPx } = size;
  const canvas = dbCtx.stmts.getCanvasById.get(canvasId);
  if (!canvas) return null;
  const safeSpan = Math.max(1e-4, Math.min(2 ** 28, Number(spanW) || 1024));
  const half = safeSpan * 0.52;
  const minx = cx - half;
  const maxx = cx + half;
  const miny = cy - half;
  const maxy = cy + half;
  const effZoom = px / safeSpan;
  const minExtent = minPx / effZoom;
  const tileZ = Math.max(-12, Math.min(12, Math.round(Math.log2(effZoom))));
  if (dbCtx.spatial) {
    const res = dbCtx.spatial.query(
      canvas, minx, maxx, miny, maxy, minExtent, maxStrokes, 0, tileZ,
      { binary: true, skipEchoes: true, skipCover: true, lodScale: effZoom * 1.5 },
    );
    return {
      rev: canvas.rev,
      strokes: res.payloads,
      echoes: [],
      complete: res.payloads.length < maxStrokes,
    };
  }
  const rows = dbCtx.stmts.queryTile.all(canvasId, minx, maxx, miny, maxy, minExtent, maxStrokes);
  rows.sort((a, b) => a.id - b.id);
  return {
    rev: canvas.rev,
    strokes: rows.map(formatPublicStroke),
    echoes: [],
    complete: rows.length < maxStrokes,
  };
}

// Multi-scale 3D volume query: fetches strokes spanning outer shell -> active zoom -> inner center
// for a single face plane so 3D Volume Free Roam shows large surface art & nested center art together.
export function queryVolumeShell(dbCtx, canvasId, cx, cy, zCenter, maxStrokes = 180) {
  const canvas = dbCtx.stmts.getCanvasById.get(canvasId);
  if (!canvas) return null;
  const zc = Math.max(-12, Math.min(12, Number.isFinite(zCenter) ? zCenter : 0));
  // 3 concentric bands: the shell just outside, the active shell, and the inner core. Art drawn more
  // than ~1.4 zoom levels further out is not fetched: the view has flown past it and hides it.
  const bands = [
    { z: Math.max(-12, zc - 1.2), cap: Math.round(maxStrokes * 0.34), spanMult: 2.2, minPx: 6.0 },
    { z: zc, cap: Math.round(maxStrokes * 0.44), spanMult: 2.2, minPx: 3.5 },
    { z: Math.min(12, zc + 2.4), cap: Math.round(maxStrokes * 0.28), spanMult: 1.8, minPx: 2.8 },
  ];
  const seen = new Set();
  const strokes = [];
  for (let bi = 0; bi < bands.length && strokes.length < maxStrokes; bi++) {
    const b = bands[bi];
    const scale = 2 ** b.z;
    const half = (360 * b.spanMult) / scale;
    const minx = cx - half;
    const maxx = cx + half;
    const miny = cy - half;
    const maxy = cy + half;
    const minExtent = b.minPx / scale;
    let batch;
    if (dbCtx.spatial) {
      const res = dbCtx.spatial.query(
        canvas, minx, maxx, miny, maxy, minExtent, b.cap, 0, Math.round(b.z),
        { binary: true, skipEchoes: true, skipCover: true, lodScale: 0 },
      );
      batch = res.payloads;
    } else {
      const rows = dbCtx.stmts.queryTile.all(canvasId, minx, maxx, miny, maxy, minExtent, b.cap);
      batch = rows.map(formatPublicStroke);
    }
    for (let i = 0; i < batch.length && strokes.length < maxStrokes; i++) {
      const s = batch[i];
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      strokes.push(s);
    }
  }
  strokes.sort((a, b) => a.id - b.id);
  return { rev: canvas.rev, strokes, echoes: [], complete: strokes.length < maxStrokes };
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
    const sheet = dbCtx.stmts.getCanvasById.get(row.canvas_id);
    const rootId = sheet && sheet.parent_id != null ? sheet.parent_id : row.canvas_id;
    const root = dbCtx.stmts.getCanvasById.get(rootId);
    if (!sheet || !root || root.state !== 'open') {
      return { ok: false, status: 409, reason: 'closed', error: 'Canvas is closed', scheduledClosed };
    }
    const chg = dbCtx.stmts.markStrokeRemoved.run(nowMs, 'self', row.id);
    if (chg.changes === 0) {
      return { ok: false, status: 404, error: 'Stroke already removed', scheduledClosed };
    }
    dbCtx.stmts.subCanvasBytes.run(row.bytes, 1, sheet.id);
    dbCtx.stmts.subRootTotals.run(row.bytes, 1, rootId);
    refundBudgetInk(dbCtx, row.session_id, row.ip_key, row.ink, nowMs, limits);
    const updatedSheet = dbCtx.stmts.getCanvasById.get(sheet.id);
    const updatedRoot = dbCtx.stmts.getCanvasById.get(rootId);
    const updatedCanvas = formatRootCanvas(dbCtx, updatedRoot, nowMs, limits);
    const me = getBudgetSnapshot(dbCtx, row.session_id, row.ip_key, nowMs, isMaster, limits);
    return {
      ok: true,
      id: row.id,
      canvasId: sheet.id,
      rootId,
      face: updatedSheet.face || null,
      sheetRev: updatedSheet.rev,
      sheetMeta: { strokeCount: updatedSheet.stroke_count, rev: updatedSheet.rev },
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
    dbCtx.spatial.onRemoveStrokes(res.canvasId, [res.id], [res.bbox], res.sheetMeta);
  }
  return res;
}

function removeStrokesTx(dbCtx, { ids, canvasId, bySessionOf, nowMs, limits }) {
  return dbCtx.tx(() => {
    let targets = [];
    if (bySessionOf != null) {
      const seedRow = dbCtx.stmts.getStrokeById.get(Number(bySessionOf));
      if (!seedRow) return { ok: true, removed: [], sheets: [], canvases: [] };
      const targetRootId = canvasId != null
        ? resolveRootId(dbCtx, Number(canvasId))
        : resolveRootId(dbCtx, seedRow.canvas_id);
      targets = dbCtx.stmts.getStrokesBySessionInTree.all(targetRootId, targetRootId, seedRow.session_id);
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

    const bySheet = new Map();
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
        const agg = bySheet.get(row.canvas_id) || { bytes: 0, count: 0 };
        agg.bytes += row.bytes;
        agg.count += 1;
        bySheet.set(row.canvas_id, agg);
      }
    }

    const sheets = [];
    const affectedRoots = new Set();
    for (const [sid, agg] of bySheet) {
      dbCtx.stmts.subCanvasBytes.run(agg.bytes, agg.count, sid);
      const sheetRow = dbCtx.stmts.getCanvasById.get(sid);
      const rootId = sheetRow.parent_id != null ? sheetRow.parent_id : sheetRow.id;
      dbCtx.stmts.subRootTotals.run(agg.bytes, agg.count, rootId);
      affectedRoots.add(rootId);
      sheets.push({
        id: sid,
        rootId,
        face: sheetRow.face || null,
        rev: sheetRow.rev,
        strokeCount: sheetRow.stroke_count,
        bytes: sheetRow.bytes,
      });
    }

    const canvases = [];
    for (const rid of affectedRoots) {
      canvases.push(formatRootCanvas(dbCtx, dbCtx.stmts.getCanvasById.get(rid), nowMs, limits));
    }

    return { ok: true, removed, sheets, canvases };
  });
}

export function removeStrokes(dbCtx, opts) {
  const res = removeStrokesTx(dbCtx, opts);
  if (res.ok && res.removed.length > 0 && dbCtx.spatial) {
    const bySheet = new Map();
    for (const r of res.removed) {
      let g = bySheet.get(r.canvasId);
      if (!g) { g = { ids: [], bboxes: [] }; bySheet.set(r.canvasId, g); }
      g.ids.push(r.id);
      g.bboxes.push(r.bbox);
    }
    const sMap = new Map(res.sheets.map((s) => [s.id, s]));
    for (const [sid, g] of bySheet) {
      const sh = sMap.get(sid);
      dbCtx.spatial.onRemoveStrokes(sid, g.ids, g.bboxes, sh ? { strokeCount: sh.strokeCount, rev: sh.rev } : null);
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
    const bySheet = new Map();
    const restored = [];
    for (const rawId of ids) {
      const id = Number(rawId);
      if (!Number.isInteger(id) || seen.has(id)) continue;
      seen.add(id);
      const row = dbCtx.stmts.getStrokeWithBbox.get(id);
      if (!row || row.removed_at == null) continue;
      const chg = dbCtx.stmts.markStrokeRestored.run(id);
      if (chg.changes > 0) attachViews(dbCtx, [row], dbCtx.stmts.getCanvasById.get(row.canvas_id).face);
      if (chg.changes > 0) {
        restored.push({
          canvasId: row.canvas_id,
          q: row.q,
          stroke: formatPublicStroke(row),
          bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
        });
        const agg = bySheet.get(row.canvas_id) || { bytes: 0, count: 0 };
        agg.bytes += row.bytes;
        agg.count += 1;
        bySheet.set(row.canvas_id, agg);
      }
    }

    const sheets = [];
    const affectedRoots = new Set();
    for (const [sid, agg] of bySheet) {
      dbCtx.stmts.addCanvasBytesRestore.run(agg.bytes, agg.count, sid);
      const sheetRow = dbCtx.stmts.getCanvasById.get(sid);
      const rootId = sheetRow.parent_id != null ? sheetRow.parent_id : sheetRow.id;
      dbCtx.stmts.addRootTotals.run(agg.bytes, agg.count, rootId);
      affectedRoots.add(rootId);
      sheets.push({
        id: sid,
        rootId,
        face: sheetRow.face || null,
        rev: sheetRow.rev,
        strokeCount: sheetRow.stroke_count,
        bytes: sheetRow.bytes,
      });
    }

    const canvases = [];
    for (const rid of affectedRoots) {
      canvases.push(formatRootCanvas(dbCtx, dbCtx.stmts.getCanvasById.get(rid), nowMs, limits));
    }

    return { ok: true, restored, sheets, canvases };
  });
}

export function restoreStrokes(dbCtx, opts) {
  const res = restoreStrokesTx(dbCtx, opts);
  if (res.ok && res.restored.length > 0 && dbCtx.spatial) {
    const bySheet = new Map();
    for (const r of res.restored) {
      let list = bySheet.get(r.canvasId);
      if (!list) { list = []; bySheet.set(r.canvasId, list); }
      list.push(r);
    }
    const sMap = new Map(res.sheets.map((s) => [s.id, s]));
    for (const [sid, list] of bySheet) {
      const sh = sMap.get(sid);
      dbCtx.spatial.onRestoreStrokes(sid, list, sh ? { strokeCount: sh.strokeCount, rev: sh.rev } : null);
    }
  }
  return res;
}

export function countBySessionOf(dbCtx, canvasId, strokeId) {
  const row = dbCtx.stmts.getStrokeById.get(Number(strokeId));
  if (!row) return 0;
  const reqRootId = resolveRootId(dbCtx, Number(canvasId));
  const rowRootId = resolveRootId(dbCtx, row.canvas_id);
  if (reqRootId !== rowRootId) return 0;
  const res = dbCtx.stmts.countStrokesBySessionInTree.get(reqRootId, reqRootId, row.session_id);
  return res ? Number(res.cnt) : 0;
}
