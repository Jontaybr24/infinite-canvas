// Anonymous drawing analytics (ink over time, live unique painters, returning sessions, brush/face usage).
// Never exposes raw IP addresses, session IDs, or painter keys.

const LIVE_STROKE_WINDOW_MS = 5 * 60 * 1000;
const ACTIVE_15M_MS = 15 * 60 * 1000;
const SESSION_GAP_MS = 30 * 60 * 1000;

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

  let canvasUnique = 0;
  let canvasReturning = 0;
  let totalInk = 0;
  let totalStrokes = 0;
  const brushCounts = new Map();
  const faceCounts = new Map();
  let canvasRows = [];

  if (root) {
    canvasRows = dbCtx.stmts.loadCanvasStatsRows.all(root.id, root.id);
    const ret = countReturning(canvasRows);
    canvasUnique = ret.unique;
    canvasReturning = ret.returning;
    totalStrokes = canvasRows.length;
    for (let i = 0; i < canvasRows.length; i++) {
      const r = canvasRows[i];
      totalInk += Number(r.ink || 0);
      brushCounts.set(r.brush, (brushCounts.get(r.brush) || 0) + 1);
      const fk = r.face || 'origin';
      let fAgg = faceCounts.get(fk);
      if (!fAgg) { fAgg = { face: r.face || null, strokes: 0, ink: 0, painters: new Set() }; faceCounts.set(fk, fAgg); }
      fAgg.strokes += 1;
      fAgg.ink += Number(r.ink || 0);
      fAgg.painters.add(r.pk);
    }
  }

  let series = [];
  if (cleanRange === 'canvas' && canvasRows.length > 0) {
    const minAt = canvasRows[0].created_at;
    const maxAt = Math.max(minAt + 60_000, canvasRows[canvasRows.length - 1].created_at);
    series = buildBuckets(canvasRows, minAt, maxAt, 28);
  } else {
    const winMs = cleanRange === '7d' ? 7 * 86_400_000 : 86_400_000;
    const count = cleanRange === '7d' ? 28 : 24;
    const startMs = nowMs - winMs;
    const winRows = dbCtx.stmts.loadWindowStatsRows.all(startMs);
    series = buildBuckets(winRows, startMs, nowMs, count);
  }

  const topBrushes = Array.from(brushCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([brush, strokes]) => ({ brush, strokes }));

  const faces = Array.from(faceCounts.values())
    .sort((a, b) => b.strokes - a.strokes)
    .slice(0, 12)
    .map((f) => ({ face: f.face, strokes: f.strokes, ink: Math.round(f.ink), painters: f.painters.size }));

  return {
    nowMs,
    range: cleanRange,
    canvasId: root ? root.id : null,
    canvasTitle: root ? root.title : null,
    livePainters: liveSet.size,
    connectedViewers: events ? events.size : 0,
    active15m: active15mRows.length,
    uniqueToday: todayRows.length,
    canvasUniquePainters: canvasUnique,
    canvasReturningPainters: canvasReturning,
    totalInk: Math.round(totalInk),
    totalStrokes,
    inkOverTime: series,
    topBrushes,
    faces,
  };
}
