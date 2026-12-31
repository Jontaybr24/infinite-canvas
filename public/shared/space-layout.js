// Where the shapes float in the dark space, and the pure math of its camera. Lengths in space are
// "units"; one face unit (the inner radius of a face) shows FACE_UNIT canvas pixels in each direction.
// The space camera looks straight on: { x, y } is the unit at the middle of the screen, `s` pixels per unit.

import { SOLIDS, getSolid, landingMatrix, matMulVec, matToQuat, quatAxisAngle, quatMul, quatToMat } from './solids.js';

export const FACE_UNIT = 720;
export const SHAPES = Object.freeze(['flat', ...SOLIDS]); // by number of faces
const FLAT = Object.freeze({
  name: 'flat',
  radius: Math.SQRT2,
  centerDist: 0,
  faces: Object.freeze([Object.freeze({
    index: 0, n: [0, 0, -1], U: [1, 0, 0], V: [0, 1, 0], c: [0, 0, 0], poly: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  })]),
});
export const getShape = (name) => getSolid(name) || FLAT;
// The body whose shrunken copies are the levels inside a shape; around the flat square that is a cube.
export const bodyOf = (name) => getSolid(name) || getSolid('cube');

// Size of each shape in space, chosen so that they look equally big
const LOOK_RADIUS = { flat: 1.16, tetrahedron: 1.3, cube: 1.14, octahedron: 1.16, dodecahedron: 1.07, icosahedron: 1.07 };
export const shapeScale = (name) => LOOK_RADIUS[name] / getShape(name).radius;
export const lookRadius = (name) => LOOK_RADIUS[name];

const RING = 2.4;
const PAD = 1.24; // room for a shape outside the ring
const NAME = 0.42; // and for the name below it

// The square in the middle; around it the shapes, fewest faces at the top, then clockwise. The ring
// stretches a little with the screen. Returns the centers and the camera that shows everything.
export function layoutSpace(vw, vh, { top = 64, bottom = 90 } = {}) {
  const w = Math.max(200, vw - 16);
  const h = Math.max(160, vh - top - bottom);
  const rx = RING * Math.max(1, Math.min(1.6, (w / h) * 0.95));
  const ry = RING * Math.max(1, Math.min(1.5, (h / w) * 0.95));
  const centers = { flat: [0, 0] };
  SOLIDS.forEach((name, i) => {
    const a = (i / SOLIDS.length) * Math.PI * 2;
    centers[name] = [Math.sin(a) * rx, -Math.cos(a) * ry];
  });
  const low = ry * Math.cos(Math.PI / 5); // the ring ends higher at the bottom than at the top
  const s = Math.min(w / (2 * (rx * 0.951 + PAD)), h / (ry + low + PAD * 2 + NAME));
  const midY = (low - ry + NAME) / 2;
  return { centers, home: { x: 0, y: midY - (top + h / 2 - vh / 2) / s, s } };
}

// One shape alone in the free part of the screen.
export function focusCamera(layout, name, vw, vh, { top = 64, bottom = 90 } = {}) {
  const [x, y] = layout.centers[name];
  const h = Math.max(160, vh - top - bottom);
  const s = (Math.min(vw, h) * 0.44) / lookRadius(name);
  return { x, y: y - (top + h / 2 - vh / 2) / s, s };
}

// Square in front of a face, `unitPx` screen pixels per face unit.
export function faceCamera(layout, name, unitPx) {
  const [x, y] = layout.centers[name];
  return { x, y, s: unitPx / shapeScale(name) };
}

// Where to land on a face so that its picture lies exactly like its canvas at { x, y, z }. Far beside the
// face or very close up there is no picture, so there the middle of the face has to do.
export function landingCamera(layout, name, { x, y, z }) {
  const near = Math.max(Math.abs(x), Math.abs(y)) < FACE_UNIT && z > -1.5 && z < 3;
  const cam = faceCamera(layout, name, near ? FACE_UNIT * 2 ** z : FACE_UNIT);
  if (near) { cam.x += (x / FACE_UNIT) * shapeScale(name); cam.y += (y / FACE_UNIT) * shapeScale(name); }
  return cam;
}

// Camera flight at an even pace: every point of the scene moves along a straight line on the screen.
export function glideCamera(a, b, t) {
  const s = a.s * (b.s / a.s) ** t;
  const k = Math.abs(b.s / a.s - 1) < 1e-4 ? 1 - t : (1 / s - 1 / b.s) / (1 / a.s - 1 / b.s);
  return { x: b.x + (a.x - b.x) * k, y: b.y + (a.y - b.y) * k, s };
}

// Where a face lies on the screen when one face unit is `px` long and the shape's center is at (x, y):
// a point (u, v) of it is at x + u*ux + v*vx. `d` points from the face into the shape, 1 = its center.
export function projectFace(face, M, px, x, y, flat = false) {
  const U = matMulVec(M, face.U);
  const V = matMulVec(M, face.V);
  const c = matMulVec(M, face.c);
  const D = flat ? matMulVec(M, [0, 0, 1]) : [-c[0], -c[1]];
  return {
    x: x + c[0] * px, y: y + c[1] * px,
    ux: U[0] * px, uy: U[1] * px, vx: V[0] * px, vy: V[1] * px, dx: D[0] * px, dy: D[1] * px,
    facing: -matMulVec(M, face.n)[2],
  };
}
export function onFace(at, sx, sy) {
  const det = at.ux * at.vy - at.vx * at.uy;
  const dx = sx - at.x, dy = sy - at.y;
  return [(dx * at.vy - dy * at.vx) / det, (dy * at.ux - dx * at.uy) / det];
}

export const toScreen = (cam, vw, vh, x, y) => [vw / 2 + (x - cam.x) * cam.s, vh / 2 + (y - cam.y) * cam.s];
export const fromScreen = (cam, vw, vh, sx, sy) => [cam.x + (sx - vw / 2) / cam.s, cam.y + (sy - vh / 2) / cam.s];

export function zoomCameraAt(cam, s, vw, vh, sx, sy) {
  const [x, y] = fromScreen(cam, vw, vh, sx, sy);
  return { x: x - (sx - vw / 2) / s, y: y - (sy - vh / 2) / s, s };
}

// Turned so that a face looks straight at the person, or a little to the side so that it reads as a body.
export const facing = (name, face) => matToQuat(landingMatrix(getShape(name).faces[face]));
// More for the pointed tetrahedron, whose other faces hide behind the front one; less for shapes with
// many faces, so that the face stays the one closest to the person.
const tiltOf = (name) => {
  const n = getShape(name).faces.length;
  const k = n > 8 ? 0.45 : n === 4 ? 1.55 : 1;
  return quatMul(quatAxisAngle(1, 0, 0, -0.3 * k), quatAxisAngle(0, 1, 0, 0.42 * k));
};
export const tilted = (name, face) => quatMul(tiltOf(name), facing(name, face));

export function frontFace(name, M) {
  let best = 0;
  let z = Infinity;
  for (const f of getShape(name).faces) {
    const d = matMulVec(M, f.n)[2];
    if (d < z - 1e-9) { z = d; best = f.index; }
  }
  return best;
}

// The face that comes to the front when the shape is turned from `face` around an axis.
export function faceToward(name, face, axis) {
  let q = facing(name, face);
  for (let i = 0; i < 40; i++) {
    q = quatMul(quatAxisAngle(...axis, 0.08), q);
    const next = frontFace(name, quatToMat(q));
    if (next !== face) return next;
  }
  return face;
}

// How big the copy of the body is whose skin goes through a point: 1 = the shape itself, 0 = its center.
export function levelAt(body, p) {
  let worst = 0;
  for (const { n } of body.faces) {
    const d = n[0] * p[0] + n[1] * p[1] + n[2] * p[2];
    if (d > worst) worst = d;
  }
  return worst / body.centerDist;
}

// The two nearest nested copies around a point (each half as big as the next) and where the line from
// the center through the point crosses them.
export function nearestLevels(body, p) {
  const at = levelAt(body, p);
  if (!(at > 2 ** -6)) return null;
  const k = Math.log2(at);
  const low = Math.abs(k - Math.round(k)) < 1e-6 ? Math.round(k) - 1 : Math.floor(k);
  const inner = 2 ** low;
  const outer = inner * 2;
  return { at, inner, outer, from: p.map((v) => (v * inner) / at), to: p.map((v) => (v * outer) / at) };
}
