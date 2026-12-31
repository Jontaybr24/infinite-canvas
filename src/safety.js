// Authoritative server-side Safe Mode & Hate Symbol classification with local-neighborhood updates.

import { createStrokeStore } from '../public/js/stroke-store.js';
import { analyzeStrokesForNsfw, grownLonger } from '../public/js/nsfw-filter.js';
import { extractStrokeFeatures } from '../public/js/nsfw-shapes.js';
import { resolveRootId } from './canvases.js';
import { attachViews, isSpaceFace, pointsSeenFrom, spaceNeighbors, splitByView } from './space-strokes.js';

export const CURRENT_SAFETY_VERSION = '7';
const MAX_STEPS = 120_000; // of reading per check while people wait: about 60 ms; ordinary writing takes a few thousand
const ARTIST_RECENT = 48; // strokes of the same hand that are read together with a new one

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

function rowToRecord(store, r, view = null) {
  const seen = view ? pointsSeenFrom(r, view) : null; // 3D strokes: the picture their artist saw
  const rec = store.retain({
    id: r.id,
    seq: r.id,
    brush: r.brush,
    color: r.color,
    opacity: r.opacity,
    width: r.width,
    seed: r.seed,
    ox: seen ? seen[0].x : r.ox,
    oy: seen ? seen[0].y : r.oy,
    q: r.q,
    ...(seen ? { _pts: seen } : { ptsBytes: r.pts }),
    t: r.created_at,
  });
  rec.artist = r.painter_key || r.session_id || '';
  return rec;
}

export function classifyRows(rows, focusIds = null, records = null, maxSteps = Infinity) {
  const store = records ? null : createStrokeStore();
  const recs = records || rows.map((r) => rowToRecord(store, r));
  const regions = analyzeStrokesForNsfw(recs, { focusIds, maxSteps });
  const map = buildFlagMap(regions);
  map.cut = Boolean(regions.cut);
  if (store) store.clear();
  return map;
}

// The same for a whole canvas, row by row, so that the rows need no room of their own.
export function classifyAll(rows) {
  const store = createStrokeStore();
  const recs = [];
  let maxId = 0;
  for (const r of rows) { recs.push(rowToRecord(store, r)); maxId = r.id; }
  const map = classifyRows(null, null, recs);
  store.clear();
  return { map, maxId };
}

// Strokes floating in 3D are judged per viewing direction.
export function classifySpaceRows(rows) {
  const map = new Map();
  for (const part of splitByView(rows)) {
    const store = createStrokeStore();
    const found = classifyRows(part.rows, null, part.rows.map((r) => rowToRecord(store, r, part.view)));
    for (const [id, v] of found) map.set(id, v);
  }
  return map;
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
  // While a scan of everything runs: strokeId -> when it was last judged here. The scan reads a sheet once and
  // saves later, so what was drawn or erased in between is only known here.
  let judged = null;
  let scans = 0;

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
                 s.flag, s.flag_reason, s.flag_score, s.flag_override, s.session_id, s.painter_key,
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
    // Nearly always nothing changes; then the database is left alone
    const differs = (r) => {
      const next = flagMap.get(r.id);
      return r.flag !== (next ? next.flag : null) || r.flag_reason !== (next ? next.reason : null);
    };
    if (!rows.some(differs)) {
      return { anyDbChange, updates: [], bboxes: [], rev: dbCtx.stmts.getCanvasById.get(canvasId)?.rev ?? 0 };
    }

    const newRev = dbCtx.tx(() => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (r.flag_override === 'nsfw') continue; // a moderator decided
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
          const cached = rowCache.get(r.id);
          if (cached && cached.row !== r) Object.assign(cached.row, { flag: nextFlag, flag_reason: nextReason, flag_score: nextScore });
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
    // One new stroke: only look at what it is part of.
    const focusIds = !allowClear && opts.strokeId ? new Set([opts.strokeId]) : null;
    const regions = mergeSeedBoxes(seeds, !allowClear);
    if (regions.length === 0) return { updates: [], bboxes: [], rev: 0 };

    const canvasRow = dbCtx.stmts.getCanvasById.get(canvasId);
    if (canvasRow && isSpaceFace(canvasRow.face)) return evaluateSpace(canvasId, seeds, opts);
    const rowMap = new Map();
    const fastIds = new Set();
    const recentIds = [];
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
    if (opts.painterKey) {
      for (const r of dbCtx.stmts.listArtistRecentIds.all(canvasId, opts.painterKey, ARTIST_RECENT)) {
        if (!rowMap.has(r.id)) recentIds.push(r.id);
      }
      // Twice as far to the sides as for other people's strokes: a long word is wider than it looks
      const near = (r) => regions.some((g) => r.q >= g.qMin && r.q <= g.qMax && r.maxy >= g.miny && r.miny <= g.maxy
        && r.maxx >= g.minx * 1.5 - g.maxx * 0.5 && r.minx <= g.maxx * 1.5 - g.minx * 0.5);
      for (const r of fetchFullRowsByIds(recentIds.filter((id) => !fastIds.has(id)))) {
        if (near(r)) rowMap.set(r.id, r);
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
    const flagMap = classifyRows(rows, focusIds, records, MAX_STEPS);

    // Adding a nearby stroke must NEVER un-hide an already-flagged drawing (a word that grows into a harmless
    // one aside); only removals/undos inside coreBox or moderator Mark Safe can clear flags.
    const grown = focusIds ? wordsGrown(rows, records, opts.strokeId, flagMap) : null;
    const canClear = (r) => {
      if (!allowClear) return grown?.has(r.id) ?? false;
      if (flagMap.cut) return false; // not everything was read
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

    note(rows, flagMap, canClear);
    return applyEvaluatedRows(canvasId, rows, flagMap, canClear);
  }

  function wordsGrown(rows, records, id, flagMap) {
    const isWord = (r) => r.flag != null && r.flag_override == null && /^(hate_)?text$/.test(r.flag_reason || '') && !flagMap.has(r.id);
    if (!rows.some(isWord)) return null;
    const words = new Set(rows.filter(isWord).map((r) => r.id));
    return new Set(grownLonger(records, id).filter((x) => words.has(x)));
  }

  function note(rows, flagMap, canClear) {
    if (!judged) return;
    const now = Date.now();
    for (const r of rows) if (flagMap.has(r.id) || canClear(r)) judged.set(r.id, now);
  }

  // The same for the 3D brush: neighbors in space, looked at from where the stroke was drawn.
  function evaluateSpace(canvasId, seeds, opts) {
    const total = { anyDbChange: false, updates: [], bboxes: [], rev: 0 };
    const done = new Set();
    const ids = opts.strokeId ? [opts.strokeId] : seeds.map((s) => s.id).filter(Boolean).slice(0, 12);
    for (const id of ids) {
      if (done.has(id)) continue;
      const near = spaceNeighbors(dbCtx, canvasId, id, opts.painterKey, ARTIST_RECENT);
      if (!near || near.rows.length === 0) continue;
      const adding = opts.allowClear === false;
      const store = createStrokeStore();
      const records = near.rows.map((r) => rowToRecord(store, r, near.view));
      const found = classifyRows(near.rows, adding ? new Set([id]) : null, records, MAX_STEPS);
      const grown = adding ? wordsGrown(near.rows, records, id, found) : null;
      const canClear = (r) => (adding ? grown?.has(r.id) ?? false : !found.cut);
      note(near.rows, found, canClear);
      const res = applyEvaluatedRows(canvasId, near.rows, found, canClear);
      for (const r of near.rows) done.add(r.id);
      total.updates.push(...res.updates);
      total.bboxes.push(...res.bboxes);
      total.rev = res.rev;
    }
    return total;
  }

  function backfillCanvas(canvasId) {
    const rows = dbCtx.stmts.loadCanvasAllActiveStrokes.all(canvasId);
    if (rows.length === 0) return { updates: [], bboxes: [], rev: 0 };
    const { face } = dbCtx.stmts.getCanvasById.get(canvasId);
    const found = isSpaceFace(face) ? classifySpaceRows(attachViews(dbCtx, rows, face)) : classifyRows(rows);
    return applyEvaluatedRows(canvasId, rows, found);
  }

  // A moderator's word is final: rescans never change these strokes again.
  function overrideStrokes(canvasId, ids, decision) {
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

    const doneIds = [];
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
        if (decision === 'nsfw') dbCtx.stmts.markStrokeNsfw.run(id, sid);
        else dbCtx.stmts.setStrokeFlagOverride.run('safe', id, sid);
        const cached = rowCache.get(id);
        if (cached) {
          rowCache.delete(id);
          cacheStore.release(id);
        }
        const nextEff = decision === 'nsfw' ? (row.flag === 'hate' ? 2 : 1) : 0;
        doneIds.push(id);
        if (prevEff !== nextEff) {
          let g = perSheet.get(sid);
          if (!g) { g = { changes: [], rev: 0 }; perSheet.set(sid, g); }
          g.changes.push({
            id,
            f: nextEff,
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
      ids: doneIds,
      updates: allUpdates,
      bboxes: allBboxes,
      rev: primaryRev,
      bySheet,
    };
  }

  function markStrokesSafe(canvasId, ids) {
    const res = overrideStrokes(canvasId, ids, 'safe');
    return { ...res, safeIds: res.ids };
  }

  return {
    evaluateNeighborhood,
    applyEvaluatedRows,
    watch(on) {
      scans += on ? 1 : -1;
      judged = scans > 0 ? judged ?? new Map() : null;
    },
    judgedSince: (id, time) => Boolean(judged) && judged.get(id) >= time,
    backfillCanvas,
    markStrokesSafe,
    markStrokesNsfw: (canvasId, ids) => overrideStrokes(canvasId, ids, 'nsfw'),
  };
}
