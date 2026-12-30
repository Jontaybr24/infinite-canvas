// Authoritative server-side Safe Mode & Hate Symbol classification with local-neighborhood updates.

import { createStrokeStore } from '../public/js/stroke-store.js';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';

export const CURRENT_SAFETY_VERSION = '2';

export function flagCodeFromRow(row) {
  if (!row || row.flag_override === 'safe') return 0;
  if (row.flag === 'hate') return 2;
  if (row.flag === 'nsfw') return 1;
  return 0;
}

function flagCodeFromCategory(cat) {
  if (cat === 'hate') return 2;
  if (cat === 'nsfw') return 1;
  return 0;
}

function rowToRecord(store, r) {
  return store.retain({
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
}

function buildFlagMap(regions) {
  // Maps strokeId -> { flag: 'nsfw' | 'hate', reason, score } with hate > nsfw precedence
  const map = new Map();
  for (let i = 0; i < regions.length; i++) {
    const reg = regions[i];
    const ids = reg.strokeIds || [];
    const flag = reg.category === 'hate' ? 'hate' : 'nsfw';
    const score = Number((reg.score || 0).toFixed(3));
    const reason = reg.reason || 'flagged';
    for (let k = 0; k < ids.length; k++) {
      const id = ids[k];
      const prev = map.get(id);
      if (
        !prev
        || (flag === 'hate' && prev.flag !== 'hate')
        || (flag === prev.flag && score > prev.score)
      ) {
        map.set(id, { flag, reason, score });
      }
    }
  }
  return map;
}

function mergeSeedBoxes(seeds) {
  if (!seeds || seeds.length === 0) return [];
  const expanded = [];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (!s || !Number.isFinite(s.minx) || !Number.isFinite(s.q) || s.q <= 0) continue;
    const ext = Math.max(s.maxx - s.minx, s.maxy - s.miny, 1e-4);
    // worldPerScreenPx at drawZoom is 8 * q; pad ~240 screen px (covers full words & shapes at that scale)
    const scalePad = Math.max(ext * 3.2, 240 * 8 * s.q);
    const pad = Math.min(scalePad, Math.max(ext * 8, 420 * 8 * s.q));
    expanded.push({
      minx: s.minx - pad,
      maxx: s.maxx + pad,
      miny: s.miny - pad,
      maxy: s.maxy + pad,
      qMin: s.q / 4.2,
      qMax: s.q * 4.2,
    });
  }
  // Merge overlapping regions in similar scale bands to avoid duplicate neighborhood scans
  const merged = [];
  for (let i = 0; i < expanded.length; i++) {
    const cur = expanded[i];
    let joined = false;
    for (let j = 0; j < merged.length; j++) {
      const m = merged[j];
      const scaleOverlap = cur.qMin <= m.qMax && cur.qMax >= m.qMin;
      const boxOverlap = cur.maxx >= m.minx && cur.minx <= m.maxx && cur.maxy >= m.miny && cur.miny <= m.maxy;
      if (scaleOverlap && boxOverlap) {
        if (cur.minx < m.minx) m.minx = cur.minx;
        if (cur.maxx > m.maxx) m.maxx = cur.maxx;
        if (cur.miny < m.miny) m.miny = cur.miny;
        if (cur.maxy > m.maxy) m.maxy = cur.maxy;
        if (cur.qMin < m.qMin) m.qMin = cur.qMin;
        if (cur.qMax > m.qMax) m.qMax = cur.qMax;
        joined = true;
        break;
      }
    }
    if (!joined) merged.push(cur);
    if (merged.length >= 12) break;
  }
  return merged;
}

export function createSafetyManager(dbCtx) {
  function applyEvaluatedRows(canvasId, rows, flagMap) {
    const effectiveChanges = [];
    let anyDbChange = false;

    const newRev = dbCtx.tx(() => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const next = flagMap.get(r.id) || null;
        const nextFlag = next ? next.flag : null;
        const nextReason = next ? next.reason : null;
        const nextScore = next ? next.score : null;

        if (r.flag !== nextFlag || r.flag_reason !== nextReason) {
          dbCtx.stmts.updateStrokeFlag.run(nextFlag, nextReason, nextScore, r.id);
          anyDbChange = true;
        }

        const prevEff = flagCodeFromRow(r);
        const nextEff = r.flag_override === 'safe' ? 0 : flagCodeFromCategory(nextFlag);
        if (prevEff !== nextEff) {
          effectiveChanges.push({
            id: r.id,
            f: nextEff,
            bbox: { minx: r.minx, maxx: r.maxx, miny: r.miny, maxy: r.maxy },
          });
        }
      }
      if (effectiveChanges.length > 0) {
        dbCtx.stmts.bumpCanvasRev.run(canvasId);
      }
      const c = dbCtx.stmts.getCanvasById.get(canvasId);
      return c ? c.rev : 0;
    });

    if (effectiveChanges.length > 0 && dbCtx.spatial) {
      dbCtx.spatial.onFlagsUpdated(canvasId, effectiveChanges, newRev);
    }

    return {
      anyDbChange,
      updates: effectiveChanges.map((c) => ({ id: c.id, f: c.f })),
      bboxes: effectiveChanges.map((c) => c.bbox),
      rev: newRev,
    };
  }

  function evaluateNeighborhood(canvasId, seeds) {
    const regions = mergeSeedBoxes(seeds);
    if (regions.length === 0) return { updates: [], bboxes: [], rev: 0 };

    const rowMap = new Map();
    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      const rows = dbCtx.stmts.queryNeighborhoodStrokes.all(
        canvasId,
        reg.minx,
        reg.maxx,
        reg.miny,
        reg.maxy,
        reg.qMin,
        reg.qMax,
      );
      for (let k = 0; k < rows.length; k++) {
        if (!rowMap.has(rows[k].id)) rowMap.set(rows[k].id, rows[k]);
      }
    }
    if (rowMap.size === 0) return { updates: [], bboxes: [], rev: 0 };

    const rows = Array.from(rowMap.values()).sort((a, b) => a.id - b.id);
    const store = createStrokeStore();
    const records = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) records[i] = rowToRecord(store, rows[i]);
    const detected = analyzeStrokesForNsfw(records);
    const flagMap = buildFlagMap(detected);
    store.clear();

    return applyEvaluatedRows(canvasId, rows, flagMap);
  }

  function backfillCanvas(canvasId) {
    const rows = dbCtx.stmts.loadCanvasAllActiveStrokes.all(canvasId);
    if (rows.length === 0) return { updates: [], bboxes: [], rev: 0 };
    const store = createStrokeStore();
    const records = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) records[i] = rowToRecord(store, rows[i]);
    const detected = analyzeStrokesForNsfw(records);
    const flagMap = buildFlagMap(detected);
    store.clear();
    return applyEvaluatedRows(canvasId, rows, flagMap);
  }

  function backfillAllIfNeeded() {
    const ver = dbCtx.stmts.getMeta.get('safety_version')?.value;
    if (ver === CURRENT_SAFETY_VERSION) return false;
    const canvases = dbCtx.stmts.listAllCanvases.all();
    for (let i = 0; i < canvases.length; i++) {
      backfillCanvas(canvases[i].id);
    }
    dbCtx.stmts.setMeta.run('safety_version', CURRENT_SAFETY_VERSION);
    return true;
  }

  function markStrokesSafe(canvasId, ids) {
    if (!Array.isArray(ids) || ids.length === 0) {
      const err = new Error('Expected non-empty ids array');
      err.status = 400;
      throw err;
    }
    const cid = Number(canvasId);
    if (!Number.isInteger(cid) || cid <= 0) {
      const err = new Error('Invalid canvasId');
      err.status = 400;
      throw err;
    }

    const effectiveChanges = [];
    const safeIds = [];
    const newRev = dbCtx.tx(() => {
      const seen = new Set();
      for (const rawId of ids) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || seen.has(id)) continue;
        seen.add(id);
        const row = dbCtx.stmts.getStrokeWithBbox.get(id);
        if (!row || row.canvas_id !== cid || row.removed_at != null) continue;
        const prevEff = flagCodeFromRow(row);
        dbCtx.stmts.setStrokeFlagOverride.run('safe', id, cid);
        safeIds.push(id);
        if (prevEff !== 0) {
          effectiveChanges.push({
            id,
            f: 0,
            bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
          });
        }
      }
      if (effectiveChanges.length > 0) {
        dbCtx.stmts.bumpCanvasRev.run(cid);
      }
      const c = dbCtx.stmts.getCanvasById.get(cid);
      return c ? c.rev : 0;
    });

    if (effectiveChanges.length > 0 && dbCtx.spatial) {
      dbCtx.spatial.onFlagsUpdated(cid, effectiveChanges, newRev);
    }

    return {
      ok: true,
      canvasId: cid,
      safeIds,
      updates: effectiveChanges.map((c) => ({ id: c.id, f: c.f })),
      bboxes: effectiveChanges.map((c) => c.bbox),
      rev: newRev,
    };
  }

  return {
    evaluateNeighborhood,
    backfillCanvas,
    backfillAllIfNeeded,
    markStrokesSafe,
  };
}
