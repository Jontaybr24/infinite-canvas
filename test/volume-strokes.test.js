// The 3D fly view: what is drawn, how strongly, and what must never be drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePoints } from '../public/shared/codec.js';
import { getSolid } from '../public/shared/solids.js';
import { shapeCenterDist } from '../public/shared/free-roam-math.js';
import {
  decodeFaceStrokes, decodeVolumeStroke, distanceOutsideFace, paintVolume, volumeStrength,
} from '../public/js/volume-strokes.js';

const SOLIDS = Object.fromEntries(['tetrahedron', 'cube', 'octahedron', 'dodecahedron', 'icosahedron'].map((s) => [s, getSolid(s)]));
const Q = 1 / 8; // drawn at zoom 0

function rawStroke(id, x, y, extra = {}) {
  const pts = Array.from({ length: 40 }, (_, i) => ({
    x: x + 30 * Math.cos(i / 6), y: y + 30 * Math.sin(i / 6), p: 0.5,
  }));
  const q = extra.q ?? Q;
  return {
    id, brush: 'pen', color: '#123456', opacity: 1, width: 6, seed: 1, ox: x, oy: y, q,
    ptsBytes: encodePoints(pts, x, y, q), ...extra,
  };
}

function fakeCtx() {
  const painted = [];
  return {
    painted, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {},
    stroke() { painted.push({ color: this.strokeStyle, alpha: this.globalAlpha }); },
  };
}

// Camera straight above the front face, looking at the center of the solid.
function viewOf(solid, zCam = 0) {
  const camDist = solid.radius * 2.45 * 2 ** -zCam;
  const { n, U, V } = solid.faces[0];
  return {
    M: [...U, ...V, -n[0], -n[1], -n[2]], pos: n.map((v) => v * camDist),
    near: camDist * 0.02, fLen: 600, halfW: 500, halfH: 400, vw: 1000, vh: 800, camDist, zCam,
  };
}
const OPTS = { snappedFace: -1, otherAlpha: 1, hideFlagged: true, maxTimeMs: null, wholePlanes: false, minPx: 1 };

test('distance to a face outline is negative inside, zero on the edge and grows outside', () => {
  for (const solid of Object.values(SOLIDS)) {
    for (const { poly } of solid.faces) {
      assert.ok(distanceOutsideFace(poly, 0, 0) < -0.5);
      const mid = [(poly[0][0] + poly[1][0]) / 2, (poly[0][1] + poly[1][1]) / 2];
      assert.ok(Math.abs(distanceOutsideFace(poly, ...mid)) < 1e-9);
      assert.ok(distanceOutsideFace(poly, mid[0] * 2, mid[1] * 2) > 0.5);
    }
  }
});

test('art drawn at a deeper zoom sits on a proportionally smaller solid', () => {
  const cube = SOLIDS.cube;
  const d = shapeCenterDist(cube);
  const depth = (s) => s.cx * cube.faces[2].n[0] + s.cy * cube.faces[2].n[1] + s.cz * cube.faces[2].n[2];
  const near = decodeVolumeStroke(rawStroke(1, 0, 0), cube.faces[2], d);
  const deep = decodeVolumeStroke(rawStroke(2, 0, 0, { q: Q / 8 }), cube.faces[2], d);
  assert.ok(Math.abs(depth(near) - d) < 1e-9);
  assert.ok(Math.abs(depth(deep) - d / 8) < 1e-9);
  assert.equal(near.count, 40, 'every point is kept, so circles stay round');
});

test('slices of one Z-axis stroke join into a line that changes depth', () => {
  const cube = SOLIDS.cube;
  const line = (id, x, q) => ({
    ...rawStroke(id, x, 0, { q }),
    ptsBytes: encodePoints([{ x, y: 0, p: 0.5 }, { x: x + 20, y: 0, p: 0.5 }], x, 0, q),
  });
  const [a, b] = decodeFaceStrokes([line(1, 0, Q), line(2, 20, Q / 2)], cube.faces[0], shapeCenterDist(cube));
  const n = cube.faces[0].n;
  const depthAt = (s, i) => s.p3[i * 3] * n[0] + s.p3[i * 3 + 1] * n[1] + s.p3[i * 3 + 2] * n[2];
  assert.ok(Math.abs(depthAt(a, 1) - depthAt(b, 0)) < 1e-9, 'the first slice ends where the second begins');
  assert.ok(depthAt(a, 0) > depthAt(a, 1) * 1.5);
});

test('surfaces already zoomed past, and art beyond the outline, step out of the way', () => {
  const s = { drawZ: 0, faceIndex: 3, outside: -0.5 };
  assert.ok(volumeStrength(s, 3, 4, 0, false) > 0.7);
  assert.equal(volumeStrength(s, 3, 4, 2, false), 0, 'two zoom levels further in, the old surface is gone');
  const beyond = { ...s, outside: 1 };
  assert.equal(volumeStrength(beyond, 3, 4, 0, false), 0);
  assert.ok(volumeStrength(beyond, 3, 4, 0, true) > 0.7, 'whole planes on request');
  assert.ok(volumeStrength({ ...beyond, faceIndex: 0 }, 3, 4, 0, false) > 0.2, 'the shared Origin plane stays in view');
  assert.ok(volumeStrength(s, 3, 4, 0, false) > volumeStrength(s, 6, 4, 0, false), 'the far side is paler');
});

test('flagged art and art newer than the time bar are never painted; a snapped face shows alone', () => {
  const solid = SOLIDS.cube;
  const d = shapeCenterDist(solid);
  const faces = new Map([
    [0, { strokes: [
      decodeVolumeStroke(rawStroke(1, 0, 0, { color: '#00aa00', t: 10 }), solid.faces[0], d),
      decodeVolumeStroke(rawStroke(2, 40, 0, { color: '#ff0000', t: 10, f: 1 }), solid.faces[0], d),
      decodeVolumeStroke(rawStroke(3, 0, 40, { color: '#0000ff', t: 99 }), solid.faces[0], d),
    ] }],
    [1, { strokes: [decodeVolumeStroke(rawStroke(4, 0, 0, { color: '#eeee00', t: 10 }), solid.faces[1], d)] }],
  ]);
  const paint = (extra) => {
    const ctx = fakeCtx();
    paintVolume(ctx, faces, viewOf(solid), { ...OPTS, ...extra });
    return ctx.painted.map((p) => p.color).sort();
  };
  assert.deepEqual(paint({ maxTimeMs: 50 }), ['#00aa00', '#eeee00']);
  assert.deepEqual(paint({}), ['#0000ff', '#00aa00', '#eeee00']);
  assert.deepEqual(paint({ hideFlagged: false, snappedFace: 0, otherAlpha: 0 }), ['#0000ff', '#00aa00', '#ff0000']);
});
