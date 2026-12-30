// Anonymous drawing analytics (ink over time, live unique painters, returning sessions, brush/face usage).
// Never exposes raw IP addresses, session IDs, or painter keys.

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

function countReturning(rows) {
  // Track distinct sessions or >= 30-min return gaps per anonymous painter key
  const byPainter = new Map(); // pk -> { sessions: Set, lastAt, bursts }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let st = byPainter.get(r.pk);
    if (!st) {
      st = { sessions: new Set([r.session_id]), lastAt: r.created_at, bursts: 1 };
      byPainter.set(r.pk, st);
    } else {
      st.sessions.add(r.session_id);
      if (r.created_at - st.lastAt >= SESSION_GAP_MS) st.bursts += 1;
      if (r.created_at > st.lastAt) st.lastAt = r.created_at;
    }
  }
  let returning = 0;
  for (const st of byPainter.values()) {
    if (st.sessions.size > 1 || st.bursts > 1) returning += 1;
  }
  return { unique: byPainter.size, returning };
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
      // Fast SQLite C++ aggregate queries scoped by sheet IDs (backed by idx_strokes_stats covering index)
      const sheets = [root, ...dbCtx.stmts.listChildSheets.all(root.id)];
      const sheetIds = sheets.map((s) => s.id);
      const faceById = new Map(sheets.map((s) => [s.id, s.face || null]));
      const ph = sheetIds.map(() => '?').join(',');
      const db = dbCtx.db;

      const totals = db.prepare(`
        SELECT COUNT(*) AS totalStrokes,
               COALESCE(SUM(ink), 0) AS totalInk,
               COUNT(DISTINCT COALESCE(painter_key, session_id)) AS uniquePainters,
               MIN(created_at) AS minAt,
               MAX(created_at) AS maxAt
        FROM strokes
        WHERE canvas_id IN (${ph}) AND removed_at IS NULL
      `).get(...sheetIds);

      const retRow = db.prepare(`
        SELECT COUNT(*) AS cnt FROM (
          SELECT COALESCE(painter_key, session_id) AS pk
          FROM strokes
          WHERE canvas_id IN (${ph}) AND removed_at IS NULL
          GROUP BY pk
          HAVING COUNT(DISTINCT session_id) > 1 OR (MAX(created_at) - MIN(created_at)) >= ?
        )
      `).get(...sheetIds, SESSION_GAP_MS);

      const topBrushes = db.prepare(`
        SELECT brush, COUNT(*) AS strokes
        FROM strokes
        WHERE canvas_id IN (${ph}) AND removed_at IS NULL
        GROUP BY brush
        ORDER BY strokes DESC
        LIMIT 6
      `).all(...sheetIds).map((r) => ({ brush: r.brush, strokes: Number(r.strokes || 0) }));

      const faceRows = db.prepare(`
        SELECT canvas_id, COUNT(*) AS strokes, COALESCE(SUM(ink), 0) AS ink,
               COUNT(DISTINCT COALESCE(painter_key, session_id)) AS painters
        FROM strokes
        WHERE canvas_id IN (${ph}) AND removed_at IS NULL
        GROUP BY canvas_id
        ORDER BY strokes DESC
        LIMIT 12
      `).all(...sheetIds);
      const faces = faceRows.map((f) => ({
        face: faceById.get(f.canvas_id) || null,
        strokes: Number(f.strokes || 0),
        ink: Math.round(Number(f.ink || 0)),
        painters: Number(f.painters || 0),
      }));

      let canvasSeries = [];
      const totalStrokes = Number(totals.totalStrokes || 0);
      if (totalStrokes > 0 && totals.minAt != null) {
        const minAt = Number(totals.minAt);
        const maxAt = Math.max(minAt + 60_000, Number(totals.maxAt || minAt));
        const bucketCount = 28;
        const step = Math.max(60_000, maxAt - minAt) / bucketCount;
        const bRows = db.prepare(`
          SELECT MIN(${bucketCount - 1}, MAX(0, CAST((created_at - ?) / ? AS INTEGER))) AS idx,
                 COALESCE(SUM(ink), 0) AS ink,
                 COUNT(*) AS strokes,
                 COUNT(DISTINCT COALESCE(painter_key, session_id)) AS painters
          FROM strokes
          WHERE canvas_id IN (${ph}) AND removed_at IS NULL
          GROUP BY idx
        `).all(minAt, step, ...sheetIds);
        const byIdx = new Map(bRows.map((r) => [Number(r.idx), r]));
        canvasSeries = new Array(bucketCount);
        for (let i = 0; i < bucketCount; i++) {
          const hitB = byIdx.get(i);
          canvasSeries[i] = {
            ts: Math.round(minAt + i * step),
            endTs: Math.round(minAt + (i + 1) * step),
            ink: hitB ? Math.round(Number(hitB.ink || 0)) : 0,
            strokes: hitB ? Number(hitB.strokes || 0) : 0,
            painters: hitB ? Number(hitB.painters || 0) : 0,
          };
        }
      }

      canvasSummary = {
        canvasUnique: Number(totals.uniquePainters || 0),
        canvasReturning: Number(retRow ? retRow.cnt : 0),
        totalInk: Math.round(Number(totals.totalInk || 0)),
        totalStrokes,
        topBrushes,
        faces,
        canvasSeries,
      };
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
