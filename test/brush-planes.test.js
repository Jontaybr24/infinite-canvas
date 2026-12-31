// The planes of the 3D brush: which axes the keys swap, the tip under the pointer, and the lines that show where it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePoints, fromBase64 } from '../public/shared/codec.js';
import { matMulVec, quatAxisAngle, quatToMat } from '../public/shared/solids.js';
import { FACE_UNIT, SHAPES, bodyOf, levelAt, tilted } from '../public/shared/space-layout.js';
import { SPACE_UNIT, planeToSpace, readDepths } from '../public/shared/space-math.js';
import { cameraOf, toScreen } from '../public/shared/volume-look.js';
import { axesOf, planeFor } from '../public/shared/brush-planes.js';
import { createSpaceBrush } from '../public/js/space-brush.js';
import { referencePoints } from '../public/js/space-guide.js';

const SHIFT = { shiftKey: true };
const CTRL = { ctrlKey: true };

function setUp(name, q, bend = 0) {
  const M = quatToMat(q);
  const look = {
    name, M, k: 200 / FACE_UNIT, wall: 200, cx: 500, cy: 400, bend, open: 1, pivot: { x: 0, y: 0 }, mid: [0, 0, 0], frame: [1, 0, 0, 0, 1, 0],
  };
  const frame = {
    name, body: bodyOf(name).name, cx: 500, cy: 400, px: 200, wall: 200, M, q, mid: [0, 0, 0], at: { x: 0, y: 0, d: 0 }, look, camera: cameraOf(look, SPACE_UNIT, 1000, 800),
  };
  const sent = [];
  const brush = createSpaceBrush({
    getFrame: () => frame, getMarks: () => [], onChange() {},
    host: { toast() {}, zAxis: () => 'off', getToolState: () => ({ brush: 'pen', color: '#112233', opacity: 1, size: 5 }), onStroke: (s) => sent.push(s) },
  });
  const { x, y, z } = axesOf(name, M);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const inAxes = (p) => ({ x: dot(p, x), y: dot(p, y), z: dot(p, z) });
  return {
    brush, frame, look, sent,
    tip: () => inAxes(planeToSpace(M, brush.tip.x, brush.tip.y, brush.tip.d)),
    points: (s) => {
      const pts = decodePoints(fromBase64(s.pts), s.ox, s.oy, s.q);
      const deep = readDepths(s.view, s.q, pts.length);
      return pts.map((p, i) => inAxes(planeToSpace(M, p.x, p.y, s.view.d + (deep ? deep[i] : 0))));
    },
  };
}
const near = (a, b, what, by = 1e-6) => assert.ok(Math.abs(a - b) < by, `${what}: ${a} and ${b}`);

test('Ctrl swaps out X, Shift swaps out Y, and from every plane the other two are one key away', () => {
  const by = (plane) => [{}, SHIFT, CTRL, { metaKey: true }].map((e) => planeFor(e, plane));
  assert.deepEqual(by('free'), ['free', 'xz', 'yz', 'yz']);
  assert.deepEqual(by('xy'), ['xy', 'xz', 'yz', 'yz']);
  assert.deepEqual(by('xz'), ['xz', 'xy', 'yz', 'yz'], 'no Y here, so Shift gives the third plane');
  assert.deepEqual(by('yz'), ['yz', 'xz', 'xy', 'xy'], 'no X here, so Ctrl does');
});

test('the tip stays under the pointer and on its plane, also in perspective', () => {
  for (const name of ['flat', 'cube', 'octahedron', 'tetrahedron']) {
    for (const bend of [0, 1 / 900]) {
      const { brush, look, tip } = setUp(name, tilted(name, 0), bend);
      for (const [plane, still] of [['xy', 'z'], ['xz', 'y'], ['yz', 'x']]) {
        brush.setPlane(plane);
        brush.resetDepth();
        for (const [sx, sy] of [[500, 400], [540, 380], [470, 430]]) {
          brush.hover({}, sx, sy);
          near(tip()[still], 0, `${name} ${plane} leaves its plane`);
          const at = toScreen(look, [brush.tip.x, brush.tip.y, brush.tip.d].map((v) => v * look.k));
          near(at[0], sx, 'under the pointer'); near(at[1], sy, 'under the pointer');
        }
      }
    }
  }
});

test('a key turns the plane around the tip, also in the middle of a line', () => {
  const { brush, tip, sent, points } = setUp('cube', tilted('cube', 0), 1 / 900);
  brush.setPlane('xy');
  brush.hover({}, 530, 420);
  const from = tip();
  brush.keys(CTRL);
  assert.equal(brush.plane, 'yz', 'the buttons show the plane at once');
  brush.hover(CTRL, 560, 400);
  near(tip().x, from.x, 'Ctrl keeps X');
  assert.ok(Math.abs(tip().z) > 5);
  const deep = tip().z;
  brush.keys({});
  brush.hover({}, 520, 390);
  near(tip().z, deep, 'without the key it goes on at the new Z');
  brush.leave();
  near(brush.depth * FACE_UNIT, deep, 'also after leaving the canvas');

  const move = (e, sx, sy) => brush.move({ pointerId: 1, pressure: 0.5, ...e }, () => ({ sx, sy }));
  brush.resetDepth();
  brush.begin({ pointerId: 1, pressure: 0.5 }, 480, 400);
  for (let i = 1; i <= 10; i++) move({}, 480 + i * 4, 400 + i);
  const turn = tip();
  for (let i = 1; i <= 10; i++) move(SHIFT, 520 + i * 2, 410 + i * 3);
  near(tip().y, turn.y, 'Shift keeps Y');
  brush.finish();
  assert.equal(sent.length, 1, 'one line');
  const line = points(sent[0]);
  near(line[0].z, 0, 'starts on X + Y', 1);
  assert.ok(line.at(-1).z > 20, 'and ends deeper');
  assert.ok(line.some((p) => Math.hypot(p.x - turn.x, p.y - turn.y, p.z - turn.z) < 2), 'it turns where the key went down, without a jump');
});

test('a plane seen from the side: up and to the right go deeper', () => {
  const { brush } = setUp('cube', quatAxisAngle(0, 1, 0, 0));
  brush.hover({}, 600, 400);
  brush.hover(SHIFT, 640, 350);
  assert.deepEqual([brush.tip.sx, brush.tip.sy].map(Math.round), [640, 400], 'Shift: sideways only');
  near(brush.depth, 0.25, 'up on the screen goes away from the person');
  brush.hover(CTRL, 690, 330);
  assert.deepEqual([brush.tip.sx, brush.tip.sy].map(Math.round), [640, 380], 'Ctrl: up and down only');
  near(brush.depth, 0.5, 'to the right too');
  brush.resetDepth();
  near(brush.depth, 0, 'back in the middle');

  const leaning = setUp('icosahedron', tilted('icosahedron', 0));
  leaning.brush.hover({}, 520, 410);
  const from = leaning.tip();
  const { sy } = leaning.brush.tip;
  leaning.brush.hover(SHIFT, 520, 430);
  near(leaning.tip().y, from.y, 'it stays exactly on the plane');
  assert.ok(leaning.brush.tip.sy > sy, 'and goes the way of the pointer');
});

test('three reference points: one along each axis, on the walls behind the tip', () => {
  for (const name of SHAPES) {
    const M = quatToMat(tilted(name, 0));
    const axes = axesOf(name, M);
    for (const at of [[0, 0, 0], [0.2, -0.3, 0.1]]) {
      const spots = referencePoints(name, M, at);
      assert.deepEqual(spots.map((s) => s.axis), ['x', 'y', 'z']);
      for (const { axis, p } of spots) {
        const way = p.map((v, i) => v - at[i]);
        const len = Math.hypot(...way);
        near(Math.abs(way.reduce((s, v, i) => s + v * axes[axis][i], 0)), len, `${name}: along ${axis}`);
        near(levelAt(bodyOf(name), p), 1, `${name}: on a wall`);
        assert.ok(matMulVec(M, way)[2] > -1e-6, 'behind the tip');
      }
    }
    for (const { p } of referencePoints(name, M, [5, 4, -6])) assert.ok(p.every(Number.isFinite), 'also from outside the volume');
  }
});

test('the guide draws a line, a point and a letter for every axis', () => {
  const { brush, frame } = setUp('cube', tilted('cube', 0), 1 / 900);
  const texts = [];
  let lines = 0;
  const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : (...a) => { if (k === 'fillText') texts.push(a[0]); if (k === 'moveTo') lines++; }), set: (t, k, v) => { t[k] = v; return true; } });
  brush.paintGuide(ctx, frame);
  assert.equal(lines, 0, 'nothing without a tip');
  brush.hover({}, 530, 420);
  brush.paintGuide(ctx, frame);
  assert.deepEqual(texts, ['X', 'Y', 'Z']);
  assert.equal(lines, 6, 'each with a dark rim');
});
