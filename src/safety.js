// Authoritative server-side Safe Mode & Hate Symbol classification with local-neighborhood updates.

import { createStrokeStore } from '../public/js/stroke-store.js';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';
import { extractStrokeFeatures } from '../public/js/nsfw-shapes.js';
import { resolveRootId } from './canvases.js';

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

function mergeSeedBoxes(seeds, tight = false) {
  if (!seeds || seeds.length === 0) return [];
  const expanded = [];
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    if (!s || !Number.isFinite(s.minx) || !Number.isFinite(s.q) || s.q <= 0) continue;
    const ext = Math.max(s.maxx - s.minx, s.maxy - s.miny, 1e-4);
    // worldPerScreenPx at drawZoom is 8 * q; covers wide words (up to ~560 px) while staying local.
    const corePad = tight
      ? Math.min(Math.max(ext * 3.2, 360 * 8 * s.q), Math.max(ext * 6, 560 * 8 * s.q))
      : Math.min(Math.max(ext * 3.5, 420 * 8 * s.q), Math.max(ext * 8, 620 * 8 * s.q));
    const outerPad = tight ? corePad : corePad * 1.5;
    expanded.push({
      cx: (s.minx + s.maxx) * 0.5,
      cy: (s.miny + s.maxy) * 0.5,
      coreMinx: s.minx - corePad,
      coreMaxx: s.maxx + corePad,
      coreMiny: s.miny - corePad,
      coreMaxy: s.maxy + corePad,
      minx: s.minx - outerPad,
      maxx: s.maxx + outerPad,
      miny: s.miny - outerPad,
      maxy: s.maxy + outerPad,
      qMin: s.q / 4.2,
      qMax: s.q * 4.2,
    });
  }
  const merged = [];
  for (let i = 0; i < expanded.length; i++) {
    const cur = expanded[i];
    let joined = false;
    for (let j = 0; j < merged.length; j++) {
      const m = merged[j];
      const scaleOverlap = cur.qMin <= m.qMax && cur.qMax >= m.qMin;
      const boxOverlap = cur.maxx >= m.minx && cur.minx <= m.maxx && cur.maxy >= m.miny && cur.miny <= m.maxy;
      if (scaleOverlap && boxOverlap) {
        if (cur.coreMinx < m.coreMinx) m.coreMinx = cur.coreMinx;
        if (cur.coreMaxx > m.coreMaxx) m.coreMaxx = cur.coreMaxx;
        if (cur.coreMiny < m.coreMiny) m.coreMiny = cur.coreMiny;
        if (cur.coreMaxy > m.coreMaxy) m.coreMaxy = cur.coreMaxy;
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
  const rowChunkStmts = new Map();
  const rowCache = new Map(); // strokeId -> { row, rec } LRU to avoid re-decoding crowded neighbors
  const MAX_ROW_CACHE = 4000;
  const cacheStore = createStrokeStore();

  function cacheRowEntry(row) {
    let entry = rowCache.get(row.id);
    if (entry) {
      rowCache.delete(row.id);
      entry.row = row;
      rowCache.set(row.id, entry);
      return entry;
    }
    const rec = rowToRecord(cacheStore, row);
    rec._nsfwFeat = extractStrokeFeatures(rec);
    entry = { row, rec };
    rowCache.set(row.id, entry);
    while (rowCache.size > MAX_ROW_CACHE) {
      const oldestId = rowCache.keys().next().value;
      rowCache.delete(oldestId);
      cacheStore.release(oldestId);
    }
    return entry;
  }

  function fetchFullRowsByIds(ids) {
    const out = [];
    const missing = [];
    for (let i = 0; i < ids.length; i++) {
      const hit = rowCache.get(ids[i]);
      if (hit) {
        rowCache.delete(ids[i]);
        rowCache.set(ids[i], hit);
        out.push(hit.row);
      } else {
        missing.push(ids[i]);
      }
    }
    for (let off = 0; off < missing.length; off += 200) {
      const slice = missing.slice(off, off + 200);
      let stmt = rowChunkStmts.get(slice.length);
      if (!stmt) {
        const ph = new Array(slice.length).fill('?').join(',');
        stmt = dbCtx.db.prepare(`
          SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed,
                 s.ox, s.oy, s.q, s.pts, s.created_at,
                 s.flag, s.flag_reason, s.flag_score, s.flag_override,
                 rt.minx, rt.maxx, rt.miny, rt.maxy
          FROM strokes s
          JOIN strokes_rt rt ON rt.id = s.id
          WHERE s.id IN (${ph}) AND s.removed_at IS NULL
        `);
        rowChunkStmts.set(slice.length, stmt);
      }
      const rows = stmt.all(...slice);
      for (let i = 0; i < rows.length; i++) {
        cacheRowEntry(rows[i]);
        out.push(rows[i]);
      }
    }
    return out;
  }

  function applyEvaluatedRows(canvasId, rows, flagMap, canClearFn = null) {
    const effectiveChanges = [];
    let anyDbChange = false;

    const newRev = dbCtx.tx(() => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const next = flagMap.get(r.id) || null;
        // Never unflag a boundary-clipped stroke in the outer halo outside core regions
        if (!next && r.flag != null && canClearFn && !canClearFn(r)) continue;
        const nextFlag = next ? next.flag : null;
        const nextReason = next ? next.reason : null;
        const nextScore = next ? next.score : null;

        const prevEff = flagCodeFromRow(r);
        if (r.flag !== nextFlag || r.flag_reason !== nextReason) {
          dbCtx.stmts.updateStrokeFlag.run(nextFlag, nextReason, nextScore, r.id);
          r.flag = nextFlag;
          r.flag_reason = nextReason;
          r.flag_score = nextScore;
          anyDbChange = true;
        }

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

  function evaluateNeighborhood(canvasId, seeds, opts = {}) {
    const allowClear = opts.allowClear !== false;
    const regions = mergeSeedBoxes(seeds, !allowClear);
    if (regions.length === 0) return { updates: [], bboxes: [], rev: 0 };

    const canvasRow = dbCtx.stmts.getCanvasById.get(canvasId);
    const rowMap = new Map();
    const fastIds = new Set();
    let usedFastGrid = false;
    const limit = allowClear ? 180 : 80;

    for (let i = 0; i < regions.length; i++) {
      const reg = regions[i];
      const gridIds = dbCtx.spatial && canvasRow
        ? dbCtx.spatial.queryNeighborhoodIds(
          canvasRow, reg.minx, reg.maxx, reg.miny, reg.maxy, reg.qMin, reg.qMax, limit, reg.cx, reg.cy,
        )
        : null;
      if (gridIds !== null) {
        usedFastGrid = true;
        for (let k = 0; k < gridIds.length; k++) fastIds.add(gridIds[k]);
      } else {
        const rows = dbCtx.stmts.queryNeighborhoodStrokes.all(
          canvasId, reg.minx, reg.maxx, reg.miny, reg.maxy, reg.qMin, reg.qMax,
        );
        for (let k = 0; k < rows.length; k++) {
          if (!rowMap.has(rows[k].id)) rowMap.set(rows[k].id, rows[k]);
        }
      }
    }
    if (usedFastGrid && fastIds.size > 0) {
      const loaded = fetchFullRowsByIds(Array.from(fastIds));
      for (let k = 0; k < loaded.length; k++) {
        if (!rowMap.has(loaded[k].id)) rowMap.set(loaded[k].id, loaded[k]);
      }
    }
    if (rowMap.size === 0) return { updates: [], bboxes: [], rev: 0 };

    const rows = Array.from(rowMap.values()).sort((a, b) => a.id - b.id);
    const records = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) records[i] = cacheRowEntry(rows[i]).rec;
    const detected = analyzeStrokesForNsfw(records);
    const flagMap = buildFlagMap(detected);

    // Adding a nearby stroke must NEVER un-hide an already-flagged drawing;
    // only removals/undos inside coreBox or moderator Mark Safe can clear flags.
    const canClear = (r) => {
      if (!allowClear) return false;
      for (let i = 0; i < regions.length; i++) {
        const reg = regions[i];
        if (
          r.q >= reg.qMin && r.q <= reg.qMax
          && r.maxx >= reg.coreMinx && r.minx <= reg.coreMaxx
          && r.maxy >= reg.coreMiny && r.miny <= reg.coreMaxy
        ) {
          return true;
        }
      }
      return false;
    };

    return applyEvaluatedRows(canvasId, rows, flagMap, canClear);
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
    const canvases = dbCtx.stmts.listAllCanvasRows.all();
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
    const targetRootId = resolveRootId(dbCtx, cid);

    const safeIds = [];
    const perSheet = new Map(); // sheetId -> { changes: [], rev: 0 }
    dbCtx.tx(() => {
      const seen = new Set();
      for (const rawId of ids) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || seen.has(id)) continue;
        seen.add(id);
        const row = dbCtx.stmts.getStrokeWithBbox.get(id);
        if (!row || row.removed_at != null) continue;
        if (row.canvas_id !== cid && resolveRootId(dbCtx, row.canvas_id) !== targetRootId) continue;
        const sid = row.canvas_id;
        const prevEff = flagCodeFromRow(row);
        dbCtx.stmts.setStrokeFlagOverride.run('safe', id, sid);
        const cached = rowCache.get(id);
        if (cached) cached.row.flag_override = 'safe';
        safeIds.push(id);
        if (prevEff !== 0) {
          let g = perSheet.get(sid);
          if (!g) { g = { changes: [], rev: 0 }; perSheet.set(sid, g); }
          g.changes.push({
            id,
            f: 0,
            bbox: { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy },
          });
        }
      }
      for (const [sid, g] of perSheet) {
        if (g.changes.length > 0) dbCtx.stmts.bumpCanvasRev.run(sid);
        const c = dbCtx.stmts.getCanvasById.get(sid);
        g.rev = c ? c.rev : 0;
      }
    });

    const bySheet = [];
    const allUpdates = [];
    const allBboxes = [];
    for (const [sid, g] of perSheet) {
      if (g.changes.length > 0 && dbCtx.spatial) {
        dbCtx.spatial.onFlagsUpdated(sid, g.changes, g.rev);
      }
      const updates = g.changes.map((c) => ({ id: c.id, f: c.f }));
      const bboxes = g.changes.map((c) => c.bbox);
      bySheet.push({ canvasId: sid, updates, bboxes, rev: g.rev });
      allUpdates.push(...updates);
      allBboxes.push(...bboxes);
    }
    const primaryRev = perSheet.get(cid)?.rev ?? (dbCtx.stmts.getCanvasById.get(cid)?.rev || 0);

    return {
      ok: true,
      canvasId: cid,
      safeIds,
      updates: allUpdates,
      bboxes: allBboxes,
      rev: primaryRev,
      bySheet,
    };
  }

  return {
    evaluateNeighborhood,
    backfillCanvas,
    backfillAllIfNeeded,
    markStrokesSafe,
  };
}
