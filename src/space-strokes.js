// Strokes of the 3D brush: checking, saving, finding them around a camera, and reading them the way
// their artist saw them (for Safe Mode and for grouping into drawings).

import { decodePoints, inkCost } from '../public/shared/codec.js';
import { parseSpaceKey } from '../public/shared/solids.js';
import {
  cleanView, placeInSpace, readDepths, spaceToPlane, viewBasis, viewDifference,
} from '../public/shared/space-math.js';

const SAME_VIEW = 0.12; // about 28 degrees
const VIEW_OVERHEAD_BYTES = 40;
const MAX_NEAR = 120;
export const SPACE_MAX_STROKES = 1500;
const REACH = 7; // how far around the camera's focus strokes are fetched, in camera distances
const SMALLEST = 0.0016; // strokes smaller than this part of the camera distance are specks

export const isSpaceFace = (face) => Boolean(parseSpaceKey(face));

function bad(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

// Adds the 3D part to a stroke that already passed the normal checks. Depth counts as length and as bytes.
export function readSpacePart(rawView, parsed, limits) {
  const view = cleanView(rawView);
  if (!view) throw bad('Invalid view');
  if (view.z && view.z.length > limits.STROKE_MAX_BYTES) throw bad('Stroke payload too large');
  let depths;
  try {
    depths = readDepths(view, parsed.q, parsed.points.length);
  } catch {
    throw bad('Invalid depth');
  }
  const { xyz, center, radius } = placeInSpace(parsed.points, view, depths);
  let length = 0;
  for (let i = 3; i < xyz.length; i += 3) {
    length += Math.hypot(xyz[i] - xyz[i - 3], xyz[i + 1] - xyz[i - 2], xyz[i + 2] - xyz[i - 1]);
  }
  return {
    view,
    center,
    radius: radius + parsed.width,
    bytes: parsed.bytes + VIEW_OVERHEAD_BYTES + (view.z ? Math.ceil(view.z.length * 0.75) : 0),
    ink: inkCost(length, parsed.width, limits.INK_BASE_COST, parsed.q),
  };
}

export function saveSpacePart(dbCtx, strokeId, sheetId, { view, center, radius }) {
  dbCtx.stmts.insertSpaceStroke.run(strokeId, JSON.stringify(view), center[0], center[1], center[2], radius);
  dbCtx.stmts.insertSpaceRt.run(
    strokeId,
    center[0] - radius, center[0] + radius,
    center[1] - radius, center[1] + radius,
    center[2] - radius, center[2] + radius,
    sheetId,
  );
}

// Rows of a 3D sheet get their `view`; rows of every other sheet are left alone.
export function attachViews(dbCtx, rows, face) {
  if (!isSpaceFace(face)) return rows;
  for (const r of rows) {
    if (r.view) continue;
    const s = dbCtx.stmts.getSpaceStroke.get(r.id);
    if (s) r.view = JSON.parse(s.view);
  }
  return rows;
}

// Strokes around the point the camera looks at, the largest first when there are too many.
export function querySpace(dbCtx, sheet, { x, y, z, dist }) {
  const reach = dist * REACH;
  const rows = dbCtx.stmts.querySpaceStrokes.all(
    sheet.id, x - reach, x + reach, y - reach, y + reach, z - reach, z + reach,
    dist * SMALLEST, SPACE_MAX_STROKES,
  );
  rows.sort((a, b) => a.id - b.id);
  for (const r of rows) r.view = JSON.parse(r.view);
  return rows;
}

// Strokes drawn from about the same direction belong together; the first one sets the direction.
export function splitByView(rows) {
  const parts = [];
  for (const r of rows) {
    if (!r.view) continue;
    let part = parts.find((p) => viewDifference(p.view, r.view) <= SAME_VIEW);
    if (!part) { part = { view: r.view, rows: [] }; parts.push(part); }
    part.rows.push(r);
  }
  return parts;
}

// The points of a stroke as seen along `view`.
export function pointsSeenFrom(row, view) {
  const pts = decodePoints(row.pts, row.ox, row.oy, row.q);
  const { xyz } = placeInSpace(pts, row.view, readDepths(row.view, row.q, pts.length));
  const M = viewBasis(view);
  return pts.map((p, i) => {
    const [px, py] = spaceToPlane(M, [xyz[i * 3], xyz[i * 3 + 1], xyz[i * 3 + 2]]);
    return { x: px, y: py, p: p.p };
  });
}

// Strokes close to a given one in space, of similar size and drawn from a similar direction.
export function spaceNeighbors(dbCtx, sheetId, strokeId, painterKey, recentCount) {
  const seed = dbCtx.stmts.getSpaceStroke.get(strokeId);
  const seedRow = seed && dbCtx.stmts.getStrokeById.get(strokeId);
  if (!seed || !seedRow) return null;
  const view = JSON.parse(seed.view);
  const pad = seed.radius + Math.max(seed.radius * 6, 420 * 8 * seedRow.q);
  const ids = new Set(dbCtx.stmts.querySpaceNear.all(
    sheetId, seed.cx - pad, seed.cx + pad, seed.cy - pad, seed.cy + pad, seed.cz - pad, seed.cz + pad,
    seedRow.q / 4.2, seedRow.q * 4.2, MAX_NEAR,
  ).map((r) => r.id));
  if (painterKey) {
    for (const r of dbCtx.stmts.listArtistRecentIds.all(sheetId, painterKey, recentCount)) ids.add(r.id);
  }
  const rows = [];
  for (const id of ids) {
    const row = dbCtx.stmts.getStrokeWithBbox.get(id);
    const sp = dbCtx.stmts.getSpaceStroke.get(id);
    if (!row || !sp || row.removed_at != null || row.q < seedRow.q / 4.2 || row.q > seedRow.q * 4.2) continue;
    if (Math.max(Math.abs(sp.cx - seed.cx), Math.abs(sp.cy - seed.cy), Math.abs(sp.cz - seed.cz)) > pad + sp.radius) continue;
    row.view = JSON.parse(sp.view);
    if (viewDifference(row.view, view) <= SAME_VIEW * 2) rows.push(row);
  }
  return { view, rows: rows.sort((a, b) => a.id - b.id) };
}
