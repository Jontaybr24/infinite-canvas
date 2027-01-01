// A space seen from outside: the faces of its shape that can be seen, turned a little to the side so that it reads as
// a body. The closer one comes, the straighter it stands; when it is entered, its front face looks straight ahead and
// is exactly as large as inside (space-travel.js). The flat one rests straight on. Turning it: space-spin.js.

import { backgroundColorAt, cornerDist } from '../shared/backgrounds.js';
import { bodyOf, getShape, onFace, projectFace, tilted } from '../shared/space-layout.js';
import { pointInPoly, quatToMat } from '../shared/solids.js';
import { clipPoly, paintPaper, trace } from './space-paper.js';

const TURNED = 0.3; // share of the shorter side of the screen: up to here it is turned all the way,
const STRAIGHT = 0.75; // and from here on not at all
const PLAIN = '#f8fafc';
const BACK = '#94a3b8'; // the empty back of the flat one
const LARGE_PX = 4000; // side faces larger than this are one color

// 1 = turned, 0 = straight; `px`: width of the front face on a screen whose shorter side is `side`
export function turnAt(px, side) {
  const t = Math.max(0, Math.min(1, (STRAIGHT - px / side) / (STRAIGHT - TURNED)));
  return t * t * (3 - 2 * t);
}

// Everything lies inside this circle, in inner radii of the front face
export const reachOfBody = (solid) => (solid === 'flat' ? Math.SQRT2 : bodyOf(solid).radius);

const matrices = new Map();
function matrixOf(solid, { face = 0, turn, q = null }) {
  if (q) return quatToMat(q);
  const key = `${solid}|${face}|${Math.round(turn * 200)}`;
  if (!matrices.has(key)) {
    if (matrices.size > 300) matrices.clear();
    matrices.set(key, quatToMat(tilted(solid, face, Math.round(turn * 200) / 200)));
  }
  return matrices.get(key);
}

// The faces that can be seen: [{ face, at, poly, facing }]; `pose` comes from space-spin.js. The flat one has a back.
export function facesSeen(solid, { cx, cy, r }, pose) {
  const shape = getShape(solid);
  const M = solid === 'flat' && !pose.q ? null : matrixOf(solid, pose);
  const out = [];
  for (const face of shape.faces) {
    const at = M ? projectFace(face, M, r, cx, cy) : { x: cx, y: cy, ux: r, uy: 0, vx: 0, vy: r, facing: 1 };
    if (at.facing > 0.02 || (solid === 'flat' && at.facing < -0.02)) out.push({ face: face.index, at, facing: at.facing, poly: face.poly.map(([u, v]) => [at.x + u * at.ux + v * at.vx, at.y + u * at.uy + v * at.vy]) });
  }
  return out.reverse();
}

// The seen face under a point, with the place on it: { face, u, v }, or null
export function faceAt(solid, place, pose, x, y) {
  for (const { face, at, poly } of facesSeen(solid, place, pose)) {
    if (pointInPoly(x, y, poly)) { const [u, v] = onFace(at, x, y); return { face, u, v }; }
  }
  return null;
}

// Around (0, 0) of `ctx`, not further than `half` pixels. `picture(ctx, face, at, poly)` paints what is drawn on a
// face and returns false when there is nothing to show yet. Returns the outlines of the faces.
export function paintBody(ctx, space, place, { pose, half, picture = null }) {
  const outlines = [];
  const faces = facesSeen(space.solid, place, pose);
  for (const { face, at, facing, poly: whole } of faces) {
    const poly = clipPoly(whole, half);
    if (poly.length < 3) continue;
    outlines.push(poly);
    if (facing < 0) {
      trace(ctx, poly);
      ctx.fillStyle = BACK;
      ctx.fill();
    } else if (!picture || !picture(ctx, face, at, poly)) {
      trace(ctx, poly);
      ctx.fillStyle = PLAIN;
      ctx.fill();
      paintPaperOn(ctx, space, face, at, poly, place, half);
    }
    if (facing > 0 && facing < 0.995) { // less light from the side
      trace(ctx, poly);
      ctx.fillStyle = `rgba(15, 23, 42, ${((1 - facing) * 0.3).toFixed(3)})`;
      ctx.fill();
    }
  }
  return outlines;
}

function paintPaperOn(ctx, space, face, at, poly, { r }, half) {
  if (!space.bg) return;
  const isStraight = [at.ux - r, at.uy, at.vx, at.vy - r].every((d) => Math.abs(d) < 1e-6 * r);
  if (isStraight) { paintPaper(ctx, space, face, { cx: at.x, cy: at.y, r, half }); return; }
  if (r > LARGE_PX) {
    trace(ctx, poly);
    ctx.fillStyle = `rgb(${backgroundColorAt(space.bg, 0, 0, cornerDist(space.solid)).map(Math.round).join(',')})`;
    ctx.fill();
    return;
  }
  ctx.save();
  ctx.transform(at.ux / r, at.uy / r, at.vx / r, at.vy / r, at.x, at.y);
  paintPaper(ctx, space, face, { cx: 0, cy: 0, r, half: r * 4 });
  ctx.restore();
}
