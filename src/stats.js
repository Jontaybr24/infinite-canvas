// Anonymous drawing analytics (ink over time, live unique painters, returning sessions, brush/face usage).
// Never exposes raw IP addresses, session IDs, or painter keys.

import { marksOf } from './mark-store.js';

const LIVE_STROKE_WINDOW_MS = 5 * 60 * 1000;
const ACTIVE_15M_MS = 15 * 60 * 1000;
const SESSION_GAP_MS = 30 * 60 * 1000;
const WINDOW_CACHE_BUCKET_MS = 10_000;
const MAX_CACHE_ENTRIES = 16;

// Per-dbCtx caches avoid re-scanning 150k+ stroke canvases on every 15 s dashboard poll.
const statsCacheByDb = new WeakMap();

function getCache(dbCtx) {
  let c = statsCacheByDb.get(dbCtx);
  if (!c) {
    c = { canvas: new Map(), window: new Map() };
    statsCacheByDb.set(dbCtx, c);
  }
  return c;
}

function setBounded(map, key, val) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > MAX_CACHE_ENTRIES) {
    const first = map.keys().next().value;
    map.delete(first);
  }
}

function buildBuckets(rows, startMs, endMs, bucketCount) {
  const span = Math.max(60_000, endMs - startMs);
  const step = span / bucketCount;
  const buckets = new Array(bucketCount);
  for (let i = 0; i < bucketCount; i++) {
    buckets[i] = {
      ts: Math.round(startMs + i * step),
      endTs: Math.round(startMs + (i + 1) * step),
      ink: 0,
      strokes: 0,
      _painters: new Set(),
    };
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.created_at < startMs || r.created_at > endMs) continue;
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((r.created_at - startMs) / step)));
    const b = buckets[idx];
    b.ink += Number(r.ink || 0);
    b.strokes += 1;
    b._painters.add(r.pk);
  }
  return buckets.map((b) => ({
    ts: b.ts,
    endTs: b.endTs,
    ink: Math.round(b.ink),
    strokes: b.strokes,
    painters: b._painters.size,
  }));
}

const SERIES_BUCKETS = 28;

// Reads the strokes of a canvas once, already added up per sheet, brush, artist, visit and time step.
function summarizeCanvas(dbCtx, root) {
  const sheets = [root, ...dbCtx.stmts.listChildSheets.all(root.id)];
  const faceById = new Map(sheets.map((s) => [s.id, s.face || null]));
  const ids = sheets.map((s) => s.id);
  const at = dbCtx.stmts.getCanvasTimeBounds.get(root.id, root.id);
  const minAt = Number(at.minAt || 0);
  const step = Math.max(60_000, Number(at.maxAt || 0) - minAt) / SERIES_BUCKETS;
  const rows = at.minAt == null ? [] : dbCtx.db.prepare(`
    SELECT canvas_id, brush, COALESCE(painter_key, session_id) AS pk, session_id,
           MIN(${SERIES_BUCKETS - 1}, CAST((created_at - ?) / ? AS INTEGER)) AS idx,
           COUNT(*) AS strokes, SUM(ink) AS ink, MIN(created_at) AS first, MAX(created_at) AS last
    FROM strokes
    WHERE canvas_id IN (${ids.map(() => '?').join(',')}) AND removed_at IS NULL
    GROUP BY canvas_id, brush, pk, session_id, idx
  `).all(minAt, step, ...ids);
  const marks = marksOf(dbCtx.db);
  const packed = new Map();
  for (const b of marks.blocks({ sheets: ids })) {
    for (const [brush, pk, session, ink, at] of marks.spread(b)) {
      const idx = Math.min(SERIES_BUCKETS - 1, Math.floor((at - minAt) / step));
      const key = `${b.canvas_id} ${brush} ${pk} ${session} ${idx}`;
      let sum = packed.get(key);
      if (!sum) packed.set(key, sum = { canvas_id: b.canvas_id, brush, pk, session_id: session, idx, strokes: 0, ink: 0, first: at, last: at });
      sum.strokes += 1;
      sum.ink += ink;
      sum.first = Math.min(sum.first, at);
      sum.last = Math.max(sum.last, at);
    }
  }
  rows.push(...packed.values());

  const brushes = new Map(), bySheet = new Map(), artists = new Map();
  const canvasSeries = rows.length === 0 ? [] : Array.from({ length: SERIES_BUCKETS }, (_, i) => ({
    ts: Math.round(minAt + i * step), endTs: Math.round(minAt + (i + 1) * step), ink: 0, strokes: 0, painters: new Set(),
  }));
  let totalInk = 0, totalStrokes = 0;
  for (const r of rows) {
    totalInk += r.ink;
    totalStrokes += r.strokes;
    brushes.set(r.brush, (brushes.get(r.brush) || 0) + r.strokes);
    if (!bySheet.has(r.canvas_id)) bySheet.set(r.canvas_id, { ink: 0, strokes: 0, painters: new Set() });
    for (const sum of [bySheet.get(r.canvas_id), canvasSeries[r.idx]]) {
      sum.ink += r.ink;
      sum.strokes += r.strokes;
      sum.painters.add(r.pk);
    }
    const a = artists.get(r.pk);
    if (!a) artists.set(r.pk, { visits: new Set([r.session_id]), first: r.first, last: r.last });
    else {
      a.visits.add(r.session_id);
      a.first = Math.min(a.first, r.first);
      a.last = Math.max(a.last, r.last);
    }
  }
  const rounded = (sum) => ({ ...sum, ink: Math.round(sum.ink), painters: sum.painters.size });
  return {
    canvasUnique: artists.size,
    canvasReturning: [...artists.values()].filter((a) => a.visits.size > 1 || a.last - a.first >= SESSION_GAP_MS).length,
    totalInk: Math.round(totalInk),
    totalStrokes,
    topBrushes: [...brushes].map(([brush, strokes]) => ({ brush, strokes })).sort((a, b) => b.strokes - a.strokes).slice(0, 6),
    faces: [...bySheet].map(([id, sum]) => ({ face: faceById.get(id), ...rounded(sum) }))
      .sort((a, b) => b.strokes - a.strokes).slice(0, 12),
    canvasSeries: canvasSeries.map(rounded),
  };
}

export function computeDrawingStats(dbCtx, events, { canvasId = null, range = '24h', nowMs = Date.now() } = {}) {
  const cleanRange = range === '7d' || range === 'canvas' ? range : '24h';
  const rootRow = canvasId != null
    ? dbCtx.stmts.getCanvasById.get(Number(canvasId))
    : dbCtx.stmts.getLatestCanvas.get();
  const root = rootRow && rootRow.parent_id == null ? rootRow : null;

  // Live unique painters = union of connected SSE painters + painters who drew in the last 5 minutes
  const liveSet = new Set();
  if (events && typeof events.getConnectedPainterKeys === 'function') {
    for (const k of events.getConnectedPainterKeys()) liveSet.add(k);
  }
  const recentLive = dbCtx.stmts.listRecentActivePainters.all(nowMs - LIVE_STROKE_WINDOW_MS);
  for (let i = 0; i < recentLive.length; i++) liveSet.add(recentLive[i].pk);

  const active15mRows = dbCtx.stmts.listRecentActivePainters.all(nowMs - ACTIVE_15M_MS);
  const d = new Date(nowMs);
  const startOfDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const todayRows = dbCtx.stmts.listRecentActivePainters.all(startOfDay);

  const cache = getCache(dbCtx);
  let canvasSummary = {
    canvasUnique: 0,
    canvasReturning: 0,
    totalInk: 0,
    totalStrokes: 0,
    topBrushes: [],
    faces: [],
    canvasSeries: [],
  };

  if (root) {
    const cKey = `${root.id}:${root.rev || 0}:${root.total_strokes || 0}:${root.total_bytes || 0}`;
    const hit = cache.canvas.get(cKey);
    if (hit) {
      canvasSummary = hit;
    } else {
      canvasSummary = summarizeCanvas(dbCtx, root);
      setBounded(cache.canvas, cKey, canvasSummary);
    }
  }

  let series = [];
  if (cleanRange === 'canvas') {
    series = canvasSummary.canvasSeries;
  } else {
    const winKey = `${cleanRange}:${Math.floor(nowMs / WINDOW_CACHE_BUCKET_MS)}:${root ? `${root.id}:${root.rev || 0}:${root.total_strokes || 0}` : 'none'}`;
    const hitWin = cache.window.get(winKey);
    if (hitWin) {
      series = hitWin;
    } else {
      const winMs = cleanRange === '7d' ? 7 * 86_400_000 : 86_400_000;
      const count = cleanRange === '7d' ? 28 : 24;
      const startMs = nowMs - winMs;
      const winRows = dbCtx.stmts.loadWindowStatsRows.all(startMs);
      series = buildBuckets(winRows, startMs, nowMs, count);
      setBounded(cache.window, winKey, series);
    }
  }

  return {
    nowMs,
    range: cleanRange,
    canvasId: root ? root.id : null,
    canvasTitle: root ? root.title : null,
    livePainters: liveSet.size,
    connectedViewers: events ? events.size : 0,
    active15m: active15mRows.length,
    uniqueToday: todayRows.length,
    canvasUniquePainters: canvasSummary.canvasUnique,
    canvasReturningPainters: canvasSummary.canvasReturning,
    totalInk: canvasSummary.totalInk,
    totalStrokes: canvasSummary.totalStrokes,
    inkOverTime: series,
    topBrushes: canvasSummary.topBrushes,
    faces: canvasSummary.faces,
  };
}
