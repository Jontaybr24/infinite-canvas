// Strokes of the 3D brush: checking, saving, finding them around a camera, and reading them the way
// their artist saw them (for Safe Mode and for grouping into drawings).

import { decodePoints, inkCost } from '../public/shared/codec.js';
import { ballInBody, middleAt, padIn3D, touchesBody } from '../public/shared/claims.js';
import { parseSpaceKey } from '../public/shared/solids.js';
import { bodyOf, frontFace, getShape } from '../public/shared/space-layout.js';
import {
  cleanView, placeInSpace, readDepths, spaceToPlane, viewBasis, viewDifference,
} from '../public/shared/space-math.js';

const SAME_VIEW = 0.12; // about 28 degrees
const VIEW_OVERHEAD_BYTES = 40;
const MAX_NEAR = 120;
export const SPACE_MAX_STROKES = 1500;
const REACH = 7; // how far around the camera's focus strokes are fetched, in camera distances
const SMALLEST = 0.0016; // strokes smaller than this part of the camera distance are specks

const ANCHORS_KEY = 'space_anchors';

export const isSpaceFace = (face) => Boolean(parseSpaceKey(face));

function bad(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

// The place the page says a new mark belongs to; only one it is drawn at (see placeOf in space-brush.js)
const DRAWN_WITHIN = 60_000; // px on the screen of the artist
function readWish(a, center, radius, q) {
  if (!Array.isArray(a) || a.length !== 2 || !a.every((v) => Number.isFinite(v) && Math.abs(v) <= 2 ** 30)) return null;
  return { at: a, within: radius + DRAWN_WITHIN * 8 * q, center }; // q = 1 / (8 * zoom)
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
    wish: readWish(rawView.a, center, radius, parsed.q),
    xyz,
    center,
    radius: radius + padIn3D(parsed),
    bytes: parsed.bytes + VIEW_OVERHEAD_BYTES + (view.z ? Math.ceil(view.z.length * 0.75) : 0),
    ink: inkCost(length, parsed.width, limits.INK_BASE_COST, parsed.q),
  };
}

// Which X, Y of the canvases a new 3D mark belongs to: every face shows it there (see castOffset in claims.js).
// Marks of one drawing have to share it, so one next to another mark takes over that one's.
// Only marks with a smaller id count. Where many lie close together, any of the closest will do.
export function anchorFor(dbCtx, id, sheetId, solid, { center, radius }, q) {
  const { U, V } = getShape(solid).faces[0];
  const home = [U, V].map((A) => A[0] * center[0] + A[1] * center[1] + A[2] * center[2]);
  const near = radius + 600 * 8 * q; // q = 1 / (8 * zoom), so most of a screen
  if (Math.hypot(...home) <= near) return [0, 0]; // made in sight of the middle of the shape
  for (const d of [near / 24, near / 5, near]) {
    const other = dbCtx.stmts.nearestSpaceStroke.get(
      id, sheetId, center[0] - d, center[0] + d, center[1] - d, center[1] + d, center[2] - d, center[2] + d,
      q / 4.2, q * 4.2, home[0], home[0], home[1], home[1], near * near, ...center,
    );
    if (other) return [other.ax, other.ay];
  }
  return home.map(Math.round);
}

const withAnchor = (view, { ax, ay }) => (ax || ay ? { ...view, a: [ax, ay] } : view);
export const viewOf = (row) => withAnchor(JSON.parse(row.view), row);

function wishOf({ wish }, solid) {
  return wish && Math.hypot(...middleAt(solid, ...wish.at).map((v, i) => v - wish.center[i])) <= wish.within ? wish.at : null;
}

// Where a new mark is in the volume as its artist sees it, for claimsAround()
export function seenByArtist(space, solid) {
  const anchor = wishOf(space, solid);
  return anchor && { anchor, faces: [frontFace(solid, viewBasis(space.view))] };
}

// `claims`: the claimed spaces it lies in; those have their own middle, when the page did not say where it belongs
export function saveSpacePart(dbCtx, strokeId, sheetId, space, q, claims = []) {
  const { view, center, radius } = space;
  const { solid } = parseSpaceKey(dbCtx.stmts.getCanvasById.get(sheetId).face);
  const [ax, ay] = space.anchor ?? wishOf(space, solid) ?? (claims.length > 0 ? [claims[0].x, claims[0].y] : anchorFor(dbCtx, strokeId, sheetId, solid, space, q));
  dbCtx.stmts.insertSpaceStroke.run(strokeId, JSON.stringify(view), center[0], center[1], center[2], radius, ax, ay);
  space.view = withAnchor(view, { ax, ay });
  dbCtx.stmts.insertSpaceRt.run(
    strokeId,
    center[0] - radius, center[0] + radius,
    center[1] - radius, center[1] + radius,
    center[2] - radius, center[2] + radius,
    sheetId,
  );
}

// 3D marks from before they had a place of their own. Runs once.
export function anchorOldMarks(dbCtx) {
  const { db, stmts } = dbCtx;
  if (stmts.getMeta.get(ANCHORS_KEY)) return;
  const rows = db.prepare(`SELECT sp.*, s.q, s.canvas_id, c.face FROM strokes_space sp JOIN strokes s ON s.id = sp.id
    JOIN canvases c ON c.id = s.canvas_id ORDER BY sp.id`).all();
  dbCtx.tx(() => {
    for (const r of rows) {
      const [ax, ay] = anchorFor(dbCtx, r.id, r.canvas_id, parseSpaceKey(r.face).solid, { center: [r.cx, r.cy, r.cz], radius: r.radius }, r.q);
      if (ax || ay) stmts.setAnchor.run(ax, ay, r.id);
    }
    stmts.setMeta.run(ANCHORS_KEY, '1');
  });
}

// The points of a saved 3D mark: [x, y, z, x, y, z, ...]
export function spacePoints(row) {
  const view = JSON.parse(row.view);
  const pts = decodePoints(row.pts, row.ox, row.oy, row.q);
  return placeInSpace(pts, view, readDepths(view, row.q, pts.length)).xyz;
}

// Marks not erased yet that touch the body of a claim, one after the other. `wanted` leaves some out before the
// slow part; `known` keeps what was decoded for the next place.
export function* marksInBody(dbCtx, sheetId, claim, wanted = () => true, known = null) {
  const mid = middleAt(claim.solid, claim.x, claim.y);
  const far = claim.r * bodyOf(claim.solid).radius;
  const rows = dbCtx.stmts.listSpaceInBox.iterate(sheetId, mid[0] - far, mid[0] + far, mid[1] - far, mid[1] + far, mid[2] - far, mid[2] + far);
  for (const row of rows) {
    if (!wanted(row)) continue;
    const pad = padIn3D(row);
    const where = ballInBody([row.cx, row.cy, row.cz], row.radius + pad - row.width, claim); // older ones have less in `radius`
    if (where < 0) continue;
    if (where === 0) {
      const points = known?.get(row.id) ?? spacePoints(row);
      if (known) known.set(row.id, points);
      if (!touchesBody(points, pad, claim)) continue;
    }
    yield row;
  }
}

// Rows of a 3D sheet get their `view`; rows of every other sheet are left alone.
export function attachViews(dbCtx, rows, face) {
  if (!isSpaceFace(face)) return rows;
  for (const r of rows) {
    if (r.view) continue;
    const s = dbCtx.stmts.getSpaceStroke.get(r.id);
    if (s) r.view = viewOf(s);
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
  for (const r of rows) r.view = viewOf(r);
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
