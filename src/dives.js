// Z-Axis strokes ("dives"): lines drawn while zooming. They are saved as a chain of slices, each at its
// own zoom, and the turning shapes join the slices again into one line that goes into the shape.

import { decodePoints } from '../public/shared/codec.js';
import { faceCount, sheetKey } from '../public/shared/solids.js';

const PER_FACE = 160;
const PER_SHAPE = 700;
const DONE_KEY = 'dives_found';
const MAX_GAP_MS = 5000;

// Slices on every face of one shape, the newest ones when there are too many. Rows carry `face`.
export function queryDives(dbCtx, rootId, solid) {
  const { stmts } = dbCtx;
  const sheets = solid === 'flat'
    ? [{ face: 0, id: rootId }]
    : Array.from({ length: faceCount(solid) }, (_, face) => ({ face, id: stmts.getChildSheet.get(rootId, sheetKey(solid, face))?.id }));
  const rows = [];
  for (const { face, id } of sheets) {
    if (id == null) continue;
    for (const row of stmts.listDives.all(id, PER_FACE)) rows.push({ ...row, face });
  }
  rows.sort((a, b) => b.id - a.id);
  return rows.slice(0, PER_SHAPE).reverse();
}

// Drawings from before slices were marked: the same artist went on with the same brush and color, at
// another zoom, right where the last stroke ended. Runs once.
export function findOldDives(dbCtx) {
  const { db, stmts } = dbCtx;
  if (stmts.getMeta.get(DONE_KEY)) return 0;
  const pairs = db.prepare(`
    SELECT id, prev, canvas_id FROM (
      SELECT id, canvas_id, brush, color, q, created_at,
             LAG(id) OVER w AS prev, LAG(brush) OVER w AS pb, LAG(color) OVER w AS pc,
             LAG(q) OVER w AS pq, LAG(created_at) OVER w AS pt
      FROM strokes
      WHERE removed_at IS NULL AND id NOT IN (SELECT id FROM strokes_space)
      WINDOW w AS (PARTITION BY canvas_id, session_id ORDER BY id)
    )
    WHERE brush = pb AND color = pc AND created_at - pt < ${MAX_GAP_MS}
      AND ABS(LOG2(q / pq)) BETWEEN 0.06 AND 1.2
    ORDER BY id
  `).all();
  const chainOf = new Map();
  dbCtx.tx(() => {
    for (const { id, prev, canvas_id: sheetId } of pairs) {
      const a = stmts.getStrokeById.get(prev);
      const b = stmts.getStrokeById.get(id);
      const end = decodePoints(a.pts, a.ox, a.oy, a.q).at(-1);
      if (!end || Math.hypot(b.ox - end.x, b.oy - end.y) > 3 * Math.max(a.width, b.width)) continue;
      const chain = chainOf.get(prev) ?? prev;
      if (chain === prev) stmts.insertDive.run(prev, sheetId, chain);
      stmts.insertDive.run(id, sheetId, chain);
      chainOf.set(id, chain);
    }
    stmts.setMeta.run(DONE_KEY, '1');
  });
  return chainOf.size;
}
