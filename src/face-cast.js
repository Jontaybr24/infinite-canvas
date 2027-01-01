// Which 3D brush strokes of a shape are seen on one of its faces: everything around the shape, looked at
// straight through that face.

import { castOffset } from '../public/shared/volume-math.js';
import { getShape } from '../public/shared/space-layout.js';
import { SPACE_MAX_STROKES, spacePoints, viewOf } from './space-strokes.js';

const SPECK = 0.0008; // strokes smaller than this part of the asked width cannot be seen
const prepared = new WeakMap();

function statement(db) {
  let stmt = prepared.get(db);
  if (!stmt) {
    stmt = db.prepare(`
      SELECT s.id, s.brush, s.color, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts,
             s.created_at, s.flag, s.flag_override, sp.view, sp.ax, sp.ay
      FROM strokes s
      JOIN strokes_space sp ON sp.id = s.id
      WHERE s.canvas_id = ? AND s.removed_at IS NULL AND sp.radius >= ?
        AND ABS(sp.cx * ? + sp.cy * ? + sp.cz * ? + sp.ax * ? + sp.ay * ? - ?) <= ? + sp.radius
        AND ABS(sp.cx * ? + sp.cy * ? + sp.cz * ? + sp.ax * ? + sp.ay * ? - ?) <= ? + sp.radius
      ORDER BY sp.radius DESC
      LIMIT ${SPACE_MAX_STROKES}
    `);
    prepared.set(db, stmt);
  }
  return stmt;
}

// The line of a 3D mark as a face shows it
export function castPoints(row, solid, faceIndex) {
  const { U, V } = getShape(solid).faces[faceIndex];
  const [dx, dy] = castOffset(solid, faceIndex, [row.ax, row.ay]);
  const xyz = spacePoints(row);
  const dot = (A, i) => A[0] * xyz[i] + A[1] * xyz[i + 1] + A[2] * xyz[i + 2];
  return Array.from({ length: xyz.length / 3 }, (_, i) => ({ x: dx + dot(U, i * 3), y: dy + dot(V, i * 3) }));
}

// Strokes inside the square of half size `r` around (x, y) on the face, or simply all while there are few.
export function queryFaceCast(dbCtx, sheet, solid, faceIndex, { x, y, r }) {
  const all = sheet.stroke_count <= SPACE_MAX_STROKES;
  const { U, V } = getShape(solid).faces[faceIndex];
  // What the place a mark belongs to adds to where it is seen, as castOffset() does in the page
  const byX = castOffset(solid, faceIndex, [1, 0]);
  const byY = castOffset(solid, faceIndex, [0, 1]);
  const reach = all ? 1e300 : r;
  const rows = statement(dbCtx.db).all(
    sheet.id, all ? 0 : r * SPECK, ...U, byX[0], byY[0], all ? 0 : x, reach, ...V, byX[1], byY[1], all ? 0 : y, reach,
  );
  rows.sort((a, b) => a.id - b.id);
  for (const row of rows) row.view = viewOf(row);
  return { rows, all };
}
