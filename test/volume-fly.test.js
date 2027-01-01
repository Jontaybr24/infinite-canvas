// Fly: the eye leaves its place in front of the volume. Going over to it nothing moves, and everything in the volume is
// seen from where the eye is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVolumeControls } from '../public/js/volume-controls.js';
import { createSpaceBrush } from '../public/js/space-brush.js';
import { createFly, inFront, nearestFace } from '../public/js/volume-fly.js';
import { formatCoordsQuery, parseCoordsFromSearch } from '../public/js/camera.js';
import { SOLIDS, matMulVec, quatAxisAngle, quatMul, quatToMat } from '../public/shared/solids.js';
import { FACE_UNIT, SHAPES, facing, frontFace, getShape, tilted } from '../public/shared/space-layout.js';
import { SPACE_UNIT, openViewFromQuery, planeToSpace, viewToQuery } from '../public/shared/space-math.js';
import { bendAt, cameraOf, facingOf, frameOfFace, onPlane, onScreen, planeOf, toScreen, underSpot } from '../public/shared/volume-look.js';
import { middleOf } from '../public/shared/volume-math.js';

const close = (a, b, eps = 1e-6) => a.length === b.length && b.every((v, i) => Math.abs(v - a[i]) < eps);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// The look volume-view.js makes, with or without `fly`
function lookAt(name, q, fly = null, { x = 0, y = 0, k = 0.5, wall = 260 } = {}) {
  const M = quatToMat(q);
  const bend = bendAt(name, wall, 1);
  const mid = middleOf(name, x, y);
  const shift = fly ? fly.shift(M, bend) : [0, 0, 0];
  return {
    name, M, k, wall, open: 1, cx: 640, cy: 400, bend, pivot: { x, y }, frame: frameOfFace(name, 0), view: { x, y, z: 0 }, lens: 1, shift, near: fly ? fly.near : 1,
    mid: mid.map((v, i) => v - (M[i] * shift[0] + M[3 + i] * shift[1] + M[6 + i] * shift[2]) / k),
  };
}
const flyIn = (name, q, eye = null) => createFly({ q, eye });

test('going from Free to Fly nothing moves on the screen', () => {
  for (const name of SHAPES) {
    const q = quatMul(quatAxisAngle(0.6, 0.8, 0, 0.4), tilted(name, 0));
    const [free, air] = [lookAt(name, q), lookAt(name, q, flyIn(name, q))];
    assert.ok(close(air.shift, [0, 0, 0]));
    assert.ok(close(air.mid, free.mid));
    for (const face of getShape(name).faces) {
      assert.ok(Math.abs(facingOf(free, face) - facingOf(air, face)) < 1e-6);
      assert.ok(close(toScreen(free, onPlane(planeOf(free, face), 40, -90)), toScreen(air, onPlane(planeOf(air, face), 40, -90))));
    }
  }
});

test('walls, 3D drawings and the pointer agree wherever the eye is', () => {
  for (const name of SHAPES) {
    for (const eye of [[0, 0, 0], [0.1, -0.05, 0.2], [1.2, 0.4, -0.9], [-0.3, 2, 0.5]]) {
      const q = quatMul(quatAxisAngle(0, 0.6, 0.8, 1.1), tilted(name, 0));
      const l = lookAt(name, q, flyIn(name, q, eye), { x: 300, y: -120 });
      const cam = cameraOf(l, 360, 1280, 800);
      for (const face of getShape(name).faces) {
        const plane = planeOf(l, face);
        for (const [a, b] of [[0, 0], [120, -60]]) {
          const [sx, sy, w] = toScreen(l, onPlane(plane, a, b));
          if (w < 0.1) continue;
          const back = underSpot(l, plane, sx, sy);
          if (back) assert.ok(close(back, [a, b], 1e-5), `${name}: the pointer finds the spot again`);
          // The same point of space, as the 3D brush sees it
          const mid = middleOf(name, 300, -120);
          const p = [0, 1, 2].map((i) => (mid[i] + (face.c[i] * l.wall + face.U[i] * a + face.V[i] * b) / l.k) / 360 - cam.pos[i]);
          const v = matMulVec(cam.M, p);
          assert.ok(close([cam.halfW + (v[0] * cam.fLen) / v[2], cam.halfH + (v[1] * cam.fLen) / v[2]], [sx, sy], 1e-4), `${name}: a 3D drawing on a wall stays on it`);
        }
      }
    }
  }
});

test('from inside every wall is seen from inside, and none is hidden for being close', () => {
  for (const name of SOLIDS) {
    const q = facing(name, 0);
    const wall = bendAt(name, 1, 1);
    for (const eye of [[0, 0, 0], getShape(name).faces[1].c.map((v) => v * wall * 0.95)]) {
      const l = lookAt(name, q, flyIn(name, q, eye));
      for (const face of getShape(name).faces) assert.ok(facingOf(l, face) < 0, name);
    }
    const { c, U } = getShape(name).faces[0];
    const beside = lookAt(name, q, flyIn(name, q, c.map((v, i) => (v * 0.88 + U[i] * 0.4) * wall)));
    assert.ok(facingOf(beside, getShape(name).faces[0]) < -0.25, 'a wall right in front is strong, however far its middle is');
  }
});

test('the volume can be left on the other side, and looked back at', () => {
  const q = facing('cube', 0);
  const fly = flyIn('cube', q);
  fly.steer([0, 0, 1], true);
  for (let i = 0; i < 80; i++) fly.step(q, 16, false);
  const l = lookAt('cube', q, fly);
  const back = getShape('cube').faces.find((f) => dot(f.n, getShape('cube').faces[0].n) < -0.99);
  assert.ok(facingOf(l, back) > 0 && l.shift[2] * l.bend < -1, 'all of it is behind');
  assert.equal(onScreen(l, back.poly.map(([u, v]) => onPlane(planeOf(l, back), u * l.wall, v * l.wall))).length, 0);
  assert.equal(nearestFace('cube', fly.eye, l.M), back.index);
  let turn = q;
  for (let i = 0; i < 100 && !(matMulVec(quatToMat(turn), fly.eye)[2] < -0.99 * Math.hypot(...fly.eye)); i++) turn = fly.look(turn, 0.02, 0);
  assert.ok(lookAt('cube', turn, fly).shift[2] * l.bend > -1, 'turned around it is in front again');
  for (let i = 0; i < 2000; i++) fly.step(turn, 16, false);
  fly.steer([0, 0, -1], true);
  for (let i = 0; i < 2000; i++) fly.step(turn, 16, false);
  assert.ok(Math.hypot(...fly.eye) < 4.001, 'nobody gets lost far outside');
});

test('a drag takes the picture along, turning never stops and the eye stays where it is', () => {
  const q = tilted('cube', 2);
  const fly = flyIn('cube', q, [0.2, 0.1, 0]);
  const eye = fly.eye.slice();
  const spot = matMulVec(quatToMat(q).slice(0, 9), [0, 0, 0]);
  assert.ok(close(spot, [0, 0, 0]));
  const M = quatToMat(q);
  const ahead = [M[6], M[7], M[8]];
  const right = matMulVec(quatToMat(fly.look(q, 0.1, 0)), ahead);
  assert.ok(right[0] > 0.1 && Math.abs(right[1]) < 0.05, 'to the right with the hand');
  const down = matMulVec(quatToMat(fly.look(q, 0, 0.1)), ahead);
  assert.ok(down[1] > 0.1 && Math.abs(down[0]) < 1e-6, 'and down');
  let turn = q;
  for (let i = 0; i < 400; i++) turn = fly.look(turn, Math.sin(i) * 0.3, Math.cos(i * 0.7) * 0.4);
  // Wherever the person looks by now, every further drag turns the view by the same amount, past straight up and down too
  for (const [dx, dy] of [[0, -0.1], [0.1, 0]]) {
    for (let i = 0; i < 60; i++) {
      const was = quatToMat(turn).slice(6, 9);
      turn = fly.look(turn, dx, dy);
      assert.ok(Math.abs(Math.acos(dot(quatToMat(turn).slice(6, 9), was)) - 0.17) < 1e-6, 'nothing holds it back');
    }
  }
  assert.ok(close(fly.eye, eye));
});

test('held keys glide to a stop, and with reduced motion they stop at once', () => {
  const q = facing('cube', 0);
  for (const calm of [false, true]) {
    const fly = flyIn('cube', q);
    fly.steer([1, 0, 0]);
    for (let i = 0; i < 40; i++) fly.step(q, 16, calm);
    const at = fly.eye.slice();
    fly.steer(null);
    fly.step(q, 16, calm);
    assert.equal(close(fly.eye, at, 1e-9), calm);
    for (let i = 0; i < 120; i++) fly.step(q, 16, calm);
    assert.equal(fly.moving, false, 'and then nothing is painted any more');
    fly.nudge(q, [0, 0, 0.1], calm);
    for (let i = 0; i < 120; i++) fly.step(q, 16, calm);
    assert.ok(Math.abs(matMulVec(quatToMat(q), fly.eye)[2] + 0.9) < 1e-3, 'a step of the wheel arrives in full');
    assert.equal(fly.moving, false);
  }
});

test('the small shape turns the volume where it is seen', () => {
  const q = tilted('cube', 0);
  const fly = flyIn('cube', q, inFront(quatToMat(q)).map((v) => v * 1.4));
  const next = quatMul(quatAxisAngle(0, 1, 0, 0.8), q);
  const before = fly.shift(quatToMat(q), 0.001);
  fly.orbit(q, next);
  assert.ok(close(fly.shift(quatToMat(next), 0.001), before, 1e-6));
});

test('a link keeps the place of the eye', () => {
  const turn = tilted('cube', 3);
  const eye = [0.125, -1.5, 0.3];
  const query = formatCoordsQuery({ x: 10, y: 20, z: 1, s: 'cube', f: 3, turn, eye });
  const at = parseCoordsFromSearch(query);
  const place = openViewFromQuery(query, 'cube', at);
  assert.ok(close(place.eye, eye) && close(place.turn, turn, 1e-4));
  const view = openViewFromQuery(viewToQuery('cube', { r: turn, d: 5 }, { x: 1, y: 2, z: 0, eye }), 'cube', at);
  assert.ok(view.view && close(view.eye, eye));
  assert.equal(openViewFromQuery(formatCoordsQuery({ x: 0, y: 0, z: 0, s: 'cube', f: 0, turn }), 'cube', at).eye, undefined, 'Free has none');
  for (const bad of ['1_2', '1_2_x', '90_0_0']) assert.equal(openViewFromQuery(`${formatCoordsQuery({ x: 0, y: 0, z: 0, turn })}&e=${bad}`, 'cube', at).eye, undefined);
});

test('the 3D brush paints under the pointer in Fly, and what it paints on stays in the volume while the eye moves', () => {
  const q = tilted('cube', 0);
  const fly = flyIn('cube', q);
  const sent = [];
  let l = lookAt('cube', q, fly, { x: 200, y: 100 });
  const brush = createSpaceBrush({
    getFrame: () => ({ name: 'cube', body: 'cube', px: l.k * FACE_UNIT, wall: l.wall, M: l.M, q, mid: l.mid, look: l, camera: cameraOf(l, SPACE_UNIT, 1280, 800) }),
    getMarks: () => [], onChange() {},
    host: { toast() {}, zAxis: () => 'off', getToolState: () => ({ brush: 'pen', color: '#112233', opacity: 1, size: 5 }), onStroke: (s) => sent.push(s) },
  });
  const eye = 1 / (l.bend * l.k);
  const spot = () => planeToSpace(l.M, brush.tip.x, brush.tip.y, brush.tip.d).map((v, i) => v + l.mid[i]);
  // A free hand is as deep as the middle of the volume, until that is closer than an arm
  for (const [ahead, deep] of [[0, 0], [0.4, -0.4], [2, -0.6]]) {
    fly.seat(q);
    fly.nudge(q, [0, 0, ahead], true);
    l = lookAt('cube', q, fly, { x: 200, y: 100 });
    brush.begin({ pressure: 0.5 }, 700, 300);
    assert.ok(Math.abs(brush.tip.d / eye - deep) < 1e-6, `${ahead}: ${brush.tip.d / eye}`);
    assert.deepEqual([brush.tip.sx, brush.tip.sy], [700, 300]);
    brush.move({ pressure: 0.5 }, () => ({ sx: 760, sy: 330 }));
    brush.finish();
  }
  assert.equal(sent.length, 3);
  // A plane of the shape keeps its place
  fly.seat(q);
  l = lookAt('cube', q, fly, { x: 200, y: 100 });
  brush.setPlane('xy');
  brush.resetDepth();
  const { n } = getShape('cube').faces[0];
  const mid = middleOf('cube', 200, 100);
  for (const step of [[0, 0, 0], [0.1, 0, 0.3], [0, 0.1, 0.2]]) {
    fly.nudge(q, step, true);
    l = lookAt('cube', q, fly, { x: 200, y: 100 });
    brush.hover({}, 600, 420);
    assert.ok(Math.abs(dot(spot().map((v, i) => v - mid[i]), n)) < 1e-6, 'through the middle of the volume, wherever the eye is');
    assert.ok(Math.abs(brush.depth) < 1e-6);
  }
});

// ---- hands and keys ----
function page(state = {}) {
  const on = new Map();
  const target = () => ({ addEventListener: (type, fn) => on.set(type, fn), removeEventListener() {}, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }), style: {}, tagName: 'CANVAS' });
  const stageEl = target();
  globalThis.window = target();
  globalThis.document = { activeElement: null, body: null };
  const log = [];
  const view = { isOn: true, isFree: true, flies: true, landing: false, flying: false, faceAt: () => -1, setLit() {} };
  for (const name of ['steer', 'step', 'lookAround', 'pan', 'zoom', 'rotate', 'release', 'hold', 'land', 'comeBack']) view[name] = (...args) => log.push([name, ...args]);
  const brush = { on: false, painting: false, down() { brush.painting = true; return true; }, up() { brush.painting = false; }, move() {}, cancel() {}, resetDepth() {}, wheel: () => false, leave() {}, hover() {} };
  Object.assign(view, state);
  createVolumeControls({ stageEl, view, renderer: { size: { vw: 1280, vh: 800 } }, getBrush: () => brush, onTap: () => false, onToggleBrush() {}, onHostKey: () => true, onMode() {}, onAllShapes() {}, onOrigin: () => log.push(['origin']) });
  const event = (e) => ({ target: stageEl, shiftKey: false, preventDefault() {}, stopImmediatePropagation() {}, ...e });
  const key = (type, code, more = {}) => on.get(type)(event({ code, key: code.replace('Key', '').toLowerCase(), ...more }));
  const hand = (type, id, x, y, button = 0) => on.get(type)(event({ type, pointerId: id, clientX: x, clientY: y, button }));
  return { on, log, view, brush, key, hand, event, last: (name) => log.filter((l) => l[0] === name).pop() };
}

test('keys fly while they are held, and never go on by themselves', () => {
  const p = page();
  p.key('keydown', 'KeyW');
  p.key('keydown', 'KeyD');
  assert.deepEqual(p.last('steer'), ['steer', [1, 0, 1], false]);
  p.on.get('keydown')(p.event({ code: 'ShiftLeft', key: 'Shift', shiftKey: true }));
  assert.equal(p.last('steer')[2], true);
  p.on.get('keyup')(p.event({ code: 'ShiftLeft', key: 'Shift' }));
  p.key('keyup', 'KeyW');
  assert.deepEqual(p.last('steer'), ['steer', [1, 0, 0], false]);
  p.on.get('blur')();
  assert.deepEqual(p.last('steer')[1], [0, 0, 0], 'the window lost the keyboard');
  p.key('keydown', 'KeyF');
  p.key('keydown', 'Digit0', { key: '0' });
  assert.ok(p.last('land') && p.last('comeBack') && !p.last('origin'));
  const free = page({ flies: false });
  free.key('keydown', 'KeyW');
  assert.equal(free.last('steer'), undefined, 'Free does not fly');
});

test('one finger looks, two move, a pinch and the wheel fly', () => {
  const p = page();
  p.hand('pointerdown', 1, 100, 100);
  p.hand('pointermove', 1, 130, 90);
  assert.deepEqual(p.last('lookAround'), ['lookAround', 30, -10]);
  p.hand('pointerdown', 2, 230, 90);
  p.hand('pointermove', 2, 330, 90);
  assert.deepEqual(p.last('pan').slice(0, 3), ['pan', 50, 0]);
  assert.ok(p.last('step')[1][2] > 0.7, 'fingers that move apart fly forward');
  assert.equal(p.last('zoom'), undefined);
  p.on.get('wheel')(p.event({ deltaY: 120, deltaX: 0, deltaMode: 0, clientX: 5, clientY: 5 }));
  assert.ok(p.last('step')[1][2] < 0, 'the wheel flies back');
});

test('with the 3D brush a drag paints, the right button looks, and nobody flies while a line is painted', () => {
  const p = page();
  p.brush.on = true;
  p.key('keydown', 'KeyW', { shiftKey: true });
  assert.deepEqual(p.last('steer'), ['steer', [0, 0, 1], false], 'Shift belongs to the brush');
  p.hand('pointerdown', 1, 100, 100);
  assert.deepEqual(p.last('steer')[1], [0, 0, 0]);
  p.hand('pointerup', 1, 100, 100);
  assert.deepEqual(p.last('steer')[1], [0, 0, 1], 'and then it goes on');
  assert.equal(p.last('lookAround'), undefined);
  p.hand('pointerdown', 1, 100, 100, 2);
  p.hand('pointermove', 1, 140, 100, 2);
  assert.ok(p.last('lookAround'));
});
