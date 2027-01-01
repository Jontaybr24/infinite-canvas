// The prepared statements of db.js that read or change marks, made to see packed ones too (mark-store.js).
// Same names, same arguments, same answers; what is not listed here only ever asks for hidden, reported,
// 3D or Z-Axis marks, which are never packed.

import { marksOf } from './mark-store.js';

const painterOf = (r) => r.painter_key ?? r.session_id;
// Rows from a block belong to everyone: callers get copies. `pts` is most of a row, and long lists do without.
const copy = (r) => ({ ...r });
const light = ({ pts, ...r }) => r;

export function markQueries(db, stmts) {
  const marks = marksOf(db);
  const one = (id) => { const [r] = marks.byIds([id]); return r && copy(r); };
  const treeOf = db.prepare('SELECT id FROM canvases WHERE id = ? OR parent_id = ?');
  const tree = (root) => treeOf.all(root, root).map((c) => c.id);
  const nameOf = db.prepare('SELECT name FROM people WHERE id = ?');
  const idOf = db.prepare('SELECT id FROM people WHERE name = ?');
  const name = (id) => (id == null ? null : nameOf.get(id)?.name ?? null);

  // Ordinary rows first, then what the blocks add
  const changing = (stmt, idAt) => ({ run(...args) { marks.takeOut([args[idAt]]); return stmt.run(...args); } });
  const ofSession = (root, session) => [...marks.packed({ sheets: tree(root), person: session })].filter((r) => r.session_id === String(session));

  const all = {
    getStrokeById: { get: one },
    getStrokeWithBbox: { get: one },
    getStrokePeople: { get(id) {
      const hot = stmts.getStrokePeople.get(id);
      if (hot) return hot;
      const r = one(id);
      return r && { canvas_id: r.canvas_id, session: name(r.session_id), ip: name(r.ip_key), painter: name(r.painter_key) };
    } },
    markStrokeRemoved: changing(stmts.markStrokeRemoved, 2),
    updateStrokeFlag: changing(stmts.updateStrokeFlag, 3),
    markStrokeNsfw: changing(stmts.markStrokeNsfw, 0),
    setStrokeFlagOverride: changing(stmts.setStrokeFlagOverride, 1),
    addReportMark: changing(stmts.addReportMark, 0),
    insertDive: changing(stmts.insertDive, 0),
    getStrokesBySessionInTree: {
      all: (root, _root, session) => [...stmts.getStrokesBySessionInTree.all(root, root, session), ...ofSession(root, session).map(light)],
    },
    countStrokesBySessionInTree: { get: (root, _root, session) => ({
      cnt: stmts.countStrokesBySessionInTree.get(root, root, session).cnt + ofSession(root, session).length,
    }) },
    loadSheetChunk: { all: (sheet, last, limit) => marks.chunk(sheet, last, limit, { removed: true }) },
    loadCanvasActiveMetaChunk: { all: (sheet, last, limit) => marks.chunk(sheet, last, limit).map(light) },
    loadCanvasAllActiveStrokes: { all: (sheet) => [...marks.each(sheet)].filter((r) => r.removed_at == null).map(copy) },
    queryNeighborhoodStrokes: { all: (sheet, minx, maxx, miny, maxy, qMin, qMax) => marks
      .inBox(sheet, { minx, maxx, miny, maxy }, { qMin, qMax, limit: 320 }).map(copy) },
    listArtistRecentIds: { all(sheet, painterKey, limit) {
      const hot = stmts.listArtistRecentIds.all(sheet, painterKey, limit);
      const person = idOf.get(painterKey)?.id;
      const since = hot.length < limit ? 0 : hot[limit - 1].id;
      return [...hot, ...marks.newestOf(sheet, person, limit, since).map((r) => ({ id: r.id }))].sort((a, b) => b.id - a.id).slice(0, limit);
    } },
    listArtistStrokesAround: { all(sheet, painter, from, to) {
      const packed = [...marks.packed({ sheets: [sheet], person: painter, from, to })].filter((r) => painterOf(r) === String(painter));
      return [...stmts.listArtistStrokesAround.all(sheet, painter, from, to), ...packed.map(light)].sort((a, b) => a.id - b.id).slice(0, 1500);
    } },
    countTreeUniquePainters: { get(root) {
      const seen = new Set(db.prepare(`SELECT DISTINCT COALESCE(painter_key, session_id) AS pk FROM strokes
        WHERE canvas_id IN (SELECT value FROM json_each(?)) AND removed_at IS NULL`).all(JSON.stringify(tree(root))).map((r) => r.pk));
      for (const b of marks.blocks({ sheets: tree(root) })) for (const g of marks.sums(b)) seen.add(g[1]);
      return { cnt: seen.size };
    } },
    listRecentActivePainters: { all(from) {
      const seen = new Set(stmts.listRecentActivePainters.all(from).map((r) => r.pk));
      const late = (r) => r.created_at >= from;
      for (const b of marks.blocks({ from })) for (const g of marks.sums(b, b.min_at < from, late)) seen.add(name(g[1]));
      return [...seen].map((pk) => ({ pk }));
    } },
    loadWindowStatsRows: { all: (from) => [...stmts.loadWindowStatsRows.all(from),
      ...marks.blocks({ from }).flatMap((b) => [...marks.spread(b)]
        .filter(([, , , , at]) => at >= from).map(([, pk, , ink, at]) => ({ pk, ink, created_at: at })))] },
    countStrokesSince: { get(from) {
      let { cnt } = stmts.countStrokesSince.get(from);
      const late = (r) => r.created_at >= from;
      for (const b of marks.blocks({ from })) for (const g of marks.sums(b, b.min_at < from, late)) cnt += g[3];
      return { cnt };
    } },
    getCanvasTimeBounds: { get(root) {
      let { minAt, maxAt } = stmts.getCanvasTimeBounds.get(root, root);
      for (const b of marks.blocks({ sheets: tree(root) })) {
        for (const g of marks.sums(b)) {
          minAt = minAt == null ? g[5] : Math.min(minAt, g[5]);
          maxAt = maxAt == null ? g[6] : Math.max(maxAt, g[6]);
        }
      }
      return { minAt, maxAt };
    } },
  };
  // A worker that only reports has a few of the statements
  return { ...stmts, ...Object.fromEntries(Object.entries(all).filter(([key]) => stmts[key])) };
}
