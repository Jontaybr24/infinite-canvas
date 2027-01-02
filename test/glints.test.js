// Glints point to drawings that are too small to be noticed, and to nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractTileEchoes } from '../src/echoes.js';
import { createCamera } from '../public/js/camera.js';
import { collectVisibleEchoes } from '../public/js/depth-glints.js';

let id = 0;
// Made at zoom `z`; a tile of 512 units is seen at zoom 0, so units are pixels
const mark = (x, y, size, z = 4) => ({ id: ++id, q: 1 / (8 * 2 ** z), minx: x, maxx: x + size, miny: y, maxy: y + size, flag: null });
const glints = (visible, hidden = []) => extractTileEchoes(visible, hidden, 0, 512, 0, 0);

test('a drawing that is only a speck has a glint that leads to it', () => {
  const [e, ...rest] = glints([mark(100, 100, 6), mark(104, 103, 5)]);
  assert.equal(rest.length, 0);
  assert.deepEqual([e.count, e.targetZ, e.buried], [2, 4, false]);
  assert.ok(Math.hypot(e.x - 105, e.y - 104) < 3);
  assert.equal(glints([], [mark(100, 100, 0.2)]).length, 1, 'as one that has vanished');
  assert.equal(glints([mark(100, 100, 6), mark(0, 0, 250, -3)]).length, 1, 'also in front of a large old mark');
});

test('what can be seen well has none', () => {
  assert.equal(glints([mark(100, 100, 40)]).length, 0);
  assert.equal(glints([mark(100, 100, 40), mark(110, 110, 5)]).length, 0, 'the eye in a face');
  assert.equal(glints(Array.from({ length: 30 }, (_, i) => mark(50 + (i % 6) * 12, 50 + Math.floor(i / 6) * 12, 6))).length, 0, 'many dots that make one picture');
  assert.equal(glints([mark(100, 100, 40)], [mark(110, 110, 0.2)]).length, 0, 'a detail nobody can see yet');
  assert.equal(glints([], Array.from({ length: 30 }, (_, i) => mark(70 + i, 100, 0.2))).length, 1, 'a drawing of marks that have all vanished');
  assert.equal(glints([mark(100, 100, 40, 0)], [mark(110, 110, 0.2, 8)]).length, 1, 'a tiny drawing inside a large one');
});

test('a gigantic stroke over everything hides no glints once it has moved out of the way', () => {
  const small = mark(100, 100, 6);
  const [far] = glints([small, mark(-9000, -9000, 20000, -10)]);
  assert.equal(far.buried, false);
  const [near] = glints([small, mark(0, 0, 400, 0)]);
  assert.deepEqual([near.buried, near.macroDrawZ], [true, 0]);
});

test('with too many in sight the largest drawings keep theirs', () => {
  const cam = createCamera();
  cam.setView(0, 0, 0);
  const all = Array.from({ length: 60 }, (_, i) => ({ x: -450 + (i % 10) * 100, y: -250 + Math.floor(i / 10) * 100, targetZ: 4, count: i + 1 }));
  const shown = collectVisibleEchoes(all, cam, 1000, 800);
  assert.deepEqual([shown.length, shown[0].count, shown.at(-1).count], [24, 60, 37]);
});
