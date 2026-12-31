// Which 3D brush strokes of a shape are seen on one of its faces: everything around the shape, looked at
// straight through that face.

import { getShape } from '../public/shared/space-layout.js';
import { SPACE_MAX_STROKES } from './space-strokes.js';

const SPECK = 0.0008; // strokes smaller than this part of the asked width cannot be seen
const prepared = new WeakMap();

function statement(db) {
  let stmt = prepared.get(db);
  if (!stmt) {
    stmt = db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts,
             s.created_at, s.flag, s.flag_override, sp.view
      FROM strokes s
      JOIN strokes_space sp ON sp.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL AND sp.radius >= ?
        AND ABS(sp.cx * ? + sp.cy * ? + sp.cz * ? - ?) <= ? + sp.radius
        AND ABS(sp.cx * ? + sp.cy * ? + sp.cz * ? - ?) <= ? + sp.radius
      ORDER BY sp.radius DESC
      LIMIT ${SPACE_MAX_STROKES}
    `);
    prepared.set(db, stmt);
  }
  return stmt;
}

// Strokes inside the square of half size `r` around (x, y) on the face, or simply all while there are few.
export function queryFaceCast(dbCtx, sheet, solid, faceIndex, { x, y, r }) {
  const all = sheet.stroke_count <= SPACE_MAX_STROKES;
  const { U, V } = getShape(solid).faces[faceIndex];
  const reach = all ? 1e300 : r;
  const rows = statement(dbCtx.db).all(sheet.id, all ? 0 : r * SPECK, ...U, all ? 0 : x, reach, ...V, all ? 0 : y, reach);
  rows.sort((a, b) => a.id - b.id);
  for (const row of rows) row.view = JSON.parse(row.view);
  return { rows, all };
}
