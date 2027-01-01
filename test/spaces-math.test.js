import test from 'node:test';
import assert from 'node:assert/strict';
import { FACE_UNIT, SHAPES } from '../public/shared/space-layout.js';
import { cleanSpot, footOf, goInside, goOutside, isBehind, radiusAt, reachesMiddle, spacesOverlap, touchesSpace } from '../public/shared/spaces.js';

const qAt = (z) => 1 / (8 * 2 ** z);
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b));

test('going in and out again leads back, and the edge of the front face stays where it is', () => {
  for (const space of [{ x: 5000.5, y: -731, z: 0 }, { x: -2e6, y: 44, z: 7.3 }, { x: 12, y: 12, z: 12 }]) {
    const view = { x: space.x + 3, y: space.y - 2, z: 4 };
    const back = goOutside(goInside(view, space), space);
    for (const k of ['x', 'y', 'z']) assert.ok(near(back[k], view[k]));
    const edge = goInside({ x: space.x + radiusAt(space.z), y: space.y, z: 0 }, space);
    assert.ok(near(edge.x, FACE_UNIT) && near(edge.y, 0));
    // As wide on the screen before and after
    assert.ok(near(2 * FACE_UNIT * 2 ** edge.z, 2 * radiusAt(space.z)));
  }
});

test('far larger strokes are background, others of about the same size or smaller are in the way', () => {
  assert.equal(isBehind(qAt(5), 5), false);
  assert.equal(isBehind(qAt(9), 5), false);
  assert.equal(isBehind(qAt(2), 5), false, 'exactly three steps further out');
  assert.equal(isBehind(qAt(1.9), 5), true);
});

test('a line is in the way when its paint comes into the circle', () => {
  const space = { solid: 'flat', x: 5000, y: 0, z: 0 };
  const r = footOf(space);
  const line = (y) => [{ x: 0, y }, { x: 9000, y }];
  assert.ok(touchesSpace(line(r - 1), 0, space));
  assert.ok(!touchesSpace(line(r + 1), 0, space));
  assert.ok(touchesSpace(line(r + 1), 2, space));
  assert.ok(touchesSpace([{ x: 5000, y: 3 }], 1, space), 'a dot');
  assert.ok(!touchesSpace([{ x: 5000, y: 300 }], 1, space));
});

test('two spaces and the middle', () => {
  const a = { solid: 'flat', x: 5000, y: 0, z: 0 };
  assert.ok(spacesOverlap(a, { ...a, x: 5000 + 2 * footOf(a) - 1 }));
  assert.ok(!spacesOverlap(a, { ...a, x: 5000 + 2 * footOf(a) }));
  assert.ok(reachesMiddle({ ...a, x: 2 * FACE_UNIT + footOf(a) - 1 }));
  assert.ok(!reachesMiddle(a));
});

test('only real places are taken', () => {
  const ok = { solid: 'cube', on: 'dodecahedron', face: 11, x: 10.123456789, y: -4, z: 2.25 };
  assert.ok(near(cleanSpot(ok).x, ok.x, 1 / 64 / 4));
  for (const bad of [{ solid: 'ball' }, { on: 'ball' }, { face: 12 }, { face: -1 }, { face: 0.5 }, { z: -0.01 }, { z: 12.1 }, { x: NaN }, { y: 2 ** 30 }, { x: '5' }]) {
    assert.equal(cleanSpot({ ...ok, ...bad }), null, JSON.stringify(bad));
  }
  assert.equal(cleanSpot(null), null);
  for (const solid of SHAPES) assert.equal(cleanSpot({ solid, x: 1, y: 1, z: 0 }).on, 'flat');
});
