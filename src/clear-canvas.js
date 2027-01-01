// Takes a canvas with all its faces out of the database, step by step: an import that failed, or a space that
// was given back.

const STEP = 400; // marks between two pauses, so nobody who is drawing has to wait

// Each `yield` is a good moment for a pause. `last` runs in the transaction that takes the canvas itself away.
export function* clearCanvas(dbCtx, rootId, last = () => {}) {
  const { db, stmts } = dbCtx;
  const some = `(SELECT id FROM strokes WHERE canvas_id = ? ORDER BY id LIMIT ${STEP})`;
  const sheets = [...stmts.listChildSheets.all(rootId).map((s) => s.id), rootId];
  for (const id of sheets) {
    const blocks = db.prepare('DELETE FROM mark_blocks WHERE id IN (SELECT id FROM mark_blocks WHERE canvas_id = ? LIMIT 8)');
    while (blocks.run(id).changes > 0) yield;
    const parts = ['strokes_rt', 'strokes_space_rt', 'strokes_space', 'strokes_dive', 'strokes_guest', 'strokes']
      .map((table) => db.prepare(`DELETE FROM ${table} WHERE id IN ${some}`));
    while (dbCtx.tx(() => parts.map((p) => p.run(id).changes).at(-1)) > 0) yield;
  }
  dbCtx.tx(() => {
    last();
    for (const id of sheets) {
      const reports = '(SELECT id FROM drawing_reports WHERE canvas_id = ?)';
      db.prepare(`DELETE FROM drawing_report_marks WHERE report_id IN ${reports}`).run(id);
      db.prepare(`DELETE FROM drawing_report_people WHERE report_id IN ${reports}`).run(id);
      for (const table of ['user_bookmarks', 'flag_reviews', 'drawing_reports']) db.prepare(`DELETE FROM ${table} WHERE canvas_id = ?`).run(id);
    }
    for (const id of sheets) db.prepare('DELETE FROM ink_by_person WHERE sheet_id = ?').run(id);
    db.prepare('DELETE FROM space_unlocks WHERE main_id = ?').run(rootId);
    for (const id of sheets) db.prepare('DELETE FROM canvases WHERE id = ?').run(id);
  });
}
