// The volume: walls that show every canvas of a shape at the same place, drawings nested by their size.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createOuterLayers } from '../src/outer.js';
import { insideOf, makeSpaceMark } from '../public/js/space-layer.js';
import { SPACE_UNIT } from '../public/shared/space-math.js';
import { SHAPES, getShape, projectFace } from '../public/shared/space-layout.js';
import { quatAxisAngle, quatToMat } from '../public/shared/solids.js';
import { glideView, middleOf, reachOf, sortIntoSheets, volumeSize } from '../public/shared/volume-math.js';

const item = (pts, z = 0, id = 0) => {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { id, z, pts: pts.flat(), box: { minx: Math.min(...xs), maxx: Math.max(...xs), miny: Math.min(...ys), maxy: Math.max(...ys) } };
};
const square = (r, z = 0) => item([[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]], z);

test('the same square on all faces of the cube closes to a cube, whatever its size', () => {
  const cube = getShape('cube');
  const M = quatToMat(quatAxisAngle(0.48, 0.6, 0.64, 0.9));
  for (const r of [40, 200, 330]) {
    const corners = new Map(); // corner on the screen -> how many squares meet there
    for (const face of cube.faces) {
      const [sheet] = sortIntoSheets([square(r)], face, 400);
      assert.ok(Math.abs(sheet.reach - r) < 1e-9);
      const at = projectFace(face, M, sheet.reach, 0, 0);
      for (const [x, y] of [[-r, -r], [r, -r], [r, r], [-r, r]]) {
        const key = [at.x + (x / sheet.reach) * at.ux + (y / sheet.reach) * at.vx, at.y + (x / sheet.reach) * at.uy + (y / sheet.reach) * at.vy].map((v) => Math.round(v * 1000)).join();
        corners.set(key, (corners.get(key) || 0) + 1);
      }
    }
    assert.equal(corners.size, 8, `${r}: a cube has eight corners`);
    assert.ok([...corners.values()].every((n) => n === 3), 'three squares meet in each');
  }
});

test('a drawing stays in one piece, others get a depth of their own, what is big belongs to the wall', () => {
  const [face] = getShape('cube').faces;
  const head = square(200), eye = item([[60, -50], [70, -50]]);
  const tiny = item([[60, 40], [66, 40]], 3); // drawn much closer up
  const far = item([[250, 250], [280, 280]]);
  const huge = square(5000, -4);
  const sheets = sortIntoSheets([head, eye, tiny, far, huge], face, 400);
  assert.deepEqual(sheets.map((s) => s.items), [[tiny], [head, eye], [far], [huge]]);
  assert.deepEqual(sheets.map((s) => s.reach), [66, 200, 280, Infinity]);
  const many = Array.from({ length: 30 }, (_, i) => item([[i * 12, 0], [i * 12 + 5, 3]]));
  const few = sortIntoSheets(many, face, 400, 3);
  assert.equal(few.length, 2);
  assert.equal(few.flatMap((s) => s.items).length, 30);
  assert.deepEqual(sortIntoSheets([], face, 400), []);
});

test('the reach of a point is 1 on every edge of a face', () => {
  for (const name of SHAPES) {
    for (const face of getShape(name).faces) {
      face.poly.forEach(([ax, ay], i) => {
        const [bx, by] = face.poly[(i + 1) % face.poly.length];
        for (const t of [0, 0.3, 0.5]) assert.ok(Math.abs(reachOf(face, ax + (bx - ax) * t, ay + (by - ay) * t) - 1) < 1e-6, name);
      });
      assert.equal(reachOf(face, 0, 0), 0);
    }
  }
});

test('one face fills the screen from inside; opened up the whole volume is in sight', () => {
  for (const [vw, vh] of [[360, 740], [740, 360], [1280, 800], [2560, 1080]]) {
    for (const name of SHAPES) {
      const shut = volumeSize(name, vw, vh, 0);
      assert.equal(shut.lens, 1);
      assert.ok(shut.wall >= Math.hypot(vw, vh) / 2, 'the walls are past the corners of the screen');
      const open = volumeSize(name, vw, vh, 1, vh - 150);
      assert.ok(getShape(name).radius * open.wall * open.lens <= Math.min(vw, vh - 150) * 0.56, `${name} fits ${vw}x${vh}`);
      const half = volumeSize(name, vw, vh, 0.5, vh - 150);
      assert.ok(half.wall < shut.wall && half.wall > open.wall && half.lens <= 1 && half.lens >= open.lens);
    }
  }
});

test('views glide from place to place', () => {
  const a = { x: 100, y: -50, z: 3 }, b = { x: 0, y: 0, z: -2 };
  for (const [t, end] of [[0, a], [1, b]]) {
    const v = glideView(a, b, t);
    for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(v[k] - end[k]) < 1e-9);
  }
  assert.deepEqual(glideView({ x: 0, y: 0, z: 1 }, { x: 10, y: 4, z: 1 }, 0.5), { x: 5, y: 2, z: 1 });
});

test('a 3D drawing is in the volume of its X and Y, whichever face it is seen from', () => {
  for (const name of ['cube', 'tetrahedron', 'octahedron', 'dodecahedron', 'icosahedron']) {
    const { U, V } = getShape(name).faces[0];
    const c = middleOf(name, 4000, 3000);
    assert.ok(Math.abs(U[0] * c[0] + U[1] * c[1] + U[2] * c[2] - 4000) < 1e-6 && Math.abs(V[0] * c[0] + V[1] * c[1] + V[2] * c[2] - 3000) < 1e-6);
    // Moving the canvas moves the middle by as much, wherever it is
    const d = middleOf(name, 4010, 2990), e = middleOf(name, 10, -10);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(d[k] - c[k] - e[k]) < 1e-6);
  }
});

test('3D strokes end at the walls of the volume around the place looked at', () => {
  const line = (x0, x1) => makeSpaceMark({ id: 1, brush: 'pen', color: '#000', opacity: 1, width: 4, seed: 1, q: 0.125, view: { r: [0, 0, 0, 1], d: 0 } },
    Array.from({ length: 41 }, (_, i) => ({ x: x0 + ((x1 - x0) * i) / 40, y: 0, p: 0.5 })), null);
  const xs = (m) => m.p3.filter((_, i) => i % 3 === 0);
  const { centerDist, radius } = getShape('cube');
  const wall = centerDist * SPACE_UNIT;

  const inside = line(-wall * 0.9, wall * 0.9);
  assert.equal(insideOf(inside, 'cube', [0, 0, 0], 1), inside, 'nothing to cut');
  const across = line(-wall * 3, wall * 3);
  const cut = insideOf(across, 'cube', [0, 0, 0], 1);
  assert.ok(Math.abs(Math.max(...xs(cut)) - centerDist) < 0.003 && Math.abs(Math.min(...xs(cut)) + centerDist) < 0.003);
  assert.equal(insideOf(across, 'cube', [0, 0, 0], 1), cut, 'worked out once');
  // Somewhere else the walls are somewhere else.
  const moved = insideOf(across, 'cube', [1, 0, 0], 1);
  assert.ok(Math.abs(Math.max(...xs(moved)) - 1 - centerDist) < 0.003);
  assert.equal(insideOf(line(wall * 5, wall * 6), 'cube', [0, 0, 0], 1), null, 'far outside');
  assert.ok(radius > centerDist);
});

test('the outermost layer of a sheet: read at the start, followed live, and hidden or removed drawings do not count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-'));
  const ctx = openDb(dir);
  const outer = createOuterLayers(ctx.db);
  try {
    const canvas = ctx.db.prepare('SELECT id FROM canvases LIMIT 1').get() || { id: Number(ctx.db.prepare("INSERT INTO canvases (title, state, started_at, max_bytes) VALUES ('Outer', 'open', 1, 1000)").run().lastInsertRowid) };
    const add = (q) => Number(ctx.db.prepare(`INSERT INTO strokes (canvas_id, session_id, ip_key, brush, color, opacity, width, seed, ox, oy, q, pts, extent, bytes, ink, created_at)
      VALUES (?, '1', '1', 'pen', '#000000', 1, 4, 1, 0, 0, ?, x'00', 1, 1, 1, 1)`).run(canvas.id, q).lastInsertRowid);
    const at = (z) => 1 / (8 * 2 ** z);
    const read = async () => { outer.refresh([canvas.id], 0); await new Promise((r) => { setTimeout(r, 40); }); return outer.zOf(canvas.id); };
    assert.equal(outer.zOf(canvas.id), undefined);
    add(at(2));
    const far = add(at(-3));
    const hidden = add(at(-6));
    ctx.db.prepare('UPDATE strokes SET flag = ? WHERE id = ?').run('hate', hidden);
    assert.equal(await read(), -3);
    outer.note(canvas.id, { q: at(1) });
    assert.equal(outer.zOf(canvas.id), -3, 'a finer one changes nothing');
    outer.note(canvas.id, { q: at(-9), f: 1 });
    assert.equal(outer.zOf(canvas.id), -3, 'a hidden one neither');
    outer.note(canvas.id, { q: at(-5) });
    assert.equal(outer.zOf(canvas.id), -5);
    ctx.db.prepare('UPDATE strokes SET removed_at = 5 WHERE id = ?').run(far);
    assert.equal(await read(), 2);
    // An undone line far inside is no reason to read everything again, one of the outermost is.
    const fine = add(at(5));
    const coarse = add(at(0));
    outer.note(canvas.id, { q: at(0) });
    ctx.db.prepare('UPDATE strokes SET removed_at = 5 WHERE id IN (?, ?)').run(fine, coarse);
    let asked = 0;
    const { refresh } = outer;
    outer.refresh = (ids) => { asked++; refresh(ids, 0); };
    outer.changed(canvas.id, [fine]);
    assert.equal(asked, 0);
    outer.changed(canvas.id, [fine, coarse]);
    assert.equal(asked, 1);
    outer.refresh = refresh;
    await new Promise((r) => { setTimeout(r, 40); });
    assert.equal(outer.zOf(canvas.id), 2);
    outer.note(canvas.id, { q: at(-12) });
    assert.equal(outer.zOf(canvas.id), -11);
  } finally {
    outer.stop();
    ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a drawing that a bigger one was painted over stays below it, and one on top of it stays its own body', () => {
  const face = getShape('cube').faces[0];
  const sky = (w) => ({ ...item([[-900, -40], [900, 40]]), w });
  const names = (items) => sortIntoSheets(items, face, 400).map((s) => s.items.map((i) => items.indexOf(i)));
  const small = { ...square(50), w: 4 };
  assert.deepEqual(names([small, sky(300)]), [[0, 1]], 'below: together, in the order they were painted');
  assert.deepEqual(names([sky(300), small]), [[1], [0]]);
  assert.deepEqual(names([small, sky(0)]), [[0], [1]], 'see-through paint hides nothing');
  const aside = { ...item([[100, 300], [160, 300], [160, 340]]), w: 4 };
  assert.deepEqual(names([aside, sky(300)]), [[0], [1]], 'only where the paint really is');
  // Between two bodies of different zoom levels too
  const card = { ...item([[-200, 0], [200, 0]], 3), w: 400 };
  assert.deepEqual(names([small, card]), [[0, 1]]);
});
