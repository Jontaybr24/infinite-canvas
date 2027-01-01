import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePoints } from '../public/shared/codec.js';
import { openDb } from '../src/db.js';
import { marksOf } from '../src/mark-store.js';

const T0 = 1_790_000_000_000;

// Two sheets whose marks were drawn in turns, so that their ids lie between each other
function site(n = 60) {
  const ctx = openDb(':memory:');
  const sheet = () => Number(ctx.db.prepare(`INSERT INTO canvases (title, state, started_at, closed_at, max_bytes)
    VALUES ('A', 'closed', 0, 1, 1e9)`).run().lastInsertRowid);
  const sheets = [sheet(), sheet()];
  ctx.db.exec("INSERT INTO people (name) VALUES ('one'), ('two')");
  for (let i = 0; i < n; i++) {
    const ox = i * 10;
    const q = 0.125 * 2 ** -(i % 3);
    const id = Number(ctx.stmts.insertStroke.run(sheets[i % 2], String(1 + (i % 4 > 1)), '1', 'pen', '#112233', 1, 8 * q * 4, i,
      ox, 0, q, encodePoints([{ x: ox, y: 0, p: 0.5 }, { x: ox + 4, y: 3, p: 0.5 }], ox, 0, q), 9, 60, 200, T0 + i * 1000).lastInsertRowid);
    ctx.stmts.insertStrokeRt.run(id, ox - 3, ox + 7, -3, 6, sheets[i % 2]);
  }
  const ids = (rows) => [...rows].map((r) => r.id);
  return { ctx, sheets, marks: ctx.marks, ids, seal: (s = 0, before = Infinity) => ctx.tx(() => ctx.marks.seal(sheets[s], Math.min(before, T0 * 2), 1)) };
}

test('sealed marks are read like all others, in the same order', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  const before = sheets.map((s) => ids(marks.each(s)));
  const box = { minx: 100, maxx: 220, miny: -1, maxy: 1 };
  const near = ids(marks.inBox(sheets[0], box));
  assert.equal(seal(0, T0 + 20_000), 10);
  assert.equal(seal(0, T0 + 40_000), 10);
  assert.equal(seal(1), 30);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM strokes').get().n, 10);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM strokes_rt').get().n, 10);
  assert.deepEqual(sheets.map((s) => ids(marks.each(s))), before);
  assert.deepEqual(ids(marks.inBox(sheets[0], box)), near);
  assert.deepEqual(ids(marks.inBox(sheets[0], box, { limit: 3 })), near.slice(0, 3));
  assert.deepEqual(ids(marks.inBox(sheets[0], box, { qMin: 0.12 })), near.filter((id) => (id - 1) % 3 === 0));
  const mixed = [before[1][3], 999, before[0][29], before[0][2]];
  assert.deepEqual(ids(marks.byIds(mixed)), [mixed[0], mixed[2], mixed[3]]);
  assert.deepEqual(marks.byIds([before[0][2]])[0].canvas_id, sheets[0]);
  for (let id = 0, all = []; ;) { // small steps skip nothing and repeat nothing
    const rows = marks.after(sheets[0], id, 3);
    if (rows.length === 0) { assert.deepEqual(all, before[0]); break; }
    all.push(...ids(rows));
    id = all[all.length - 1];
  }
});

test('looking for what is near finds the same marks, and a mark that is no block\'s opens none', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  const box = { minx: 100, maxx: 420, miny: -1, maxy: 1 };
  const all = ids(marks.inBox(sheets[0], box)).sort((a, b) => a - b);
  seal(0, T0 + 30_000);
  seal(0, T0 + 50_000);
  assert.equal([...marks.warm(sheets[0], box)].length, 2);
  assert.equal([...marks.warm(sheets[0], box)].length, 0);
  assert.deepEqual(ids(marks.near(sheets[0], box)).sort((a, b) => a - b), all);
  marks.forget();
  const between = ids(marks.each(sheets[1]))[3]; // its id lies between those of a block
  marks.forget();
  assert.equal(ctx.tx(() => marks.takeOut([between])), 0);
  assert.equal([...marks.warm(sheets[0], box)].length, 2); // none was read for it
});

test('marks can be asked for by person and by time', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  const mine = ids(ctx.db.prepare("SELECT id FROM strokes WHERE session_id = '2' AND canvas_id = ?").all(sheets[0]));
  seal(0);
  seal(1);
  assert.deepEqual(ids(marks.packed({ sheets: [sheets[0]], person: 2 })), mine);
  assert.equal(ids(marks.packed({ person: 77 })).length, 0);
  assert.equal(ids(marks.packed({ from: T0 + 50_000 })).length, 10);
  assert.equal(ids(marks.packed({ to: T0 + 4000 })).length, 5);
});

test('a mark that has to change is taken out once, and can be packed again', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  seal(0);
  const all = ids(marks.each(sheets[0]));
  assert.equal(ctx.tx(() => marks.takeOut([all[4], all[5]])), 2);
  assert.equal(ctx.tx(() => marks.takeOut([all[4]])), 0);
  assert.deepEqual(ids(marks.each(sheets[0])), all);
  ctx.stmts.markStrokeRemoved.run(T0, 'self', all[4]);
  assert.equal(ids(marks.inBox(sheets[0], { minx: -1e9, maxx: 1e9, miny: -1e9, maxy: 1e9 })).length, 29);
  assert.equal(seal(0), 1); // only the one that is not removed
  ctx.stmts.markStrokeRestored.run(all[4]);
  assert.equal(seal(0), 1);
  assert.deepEqual(ids(marks.each(sheets[0])), all);
  ctx.tx(() => marks.takeOut(all));
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM mark_blocks').get().n, 0);
  assert.deepEqual(ids(marks.each(sheets[0])), all);
});

test('hidden marks stay rows, and a failure on the way changes nothing', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  const all = ids(marks.each(sheets[0]));
  ctx.stmts.updateStrokeFlag.run('nsfw', 'x', 1, all[0]);
  assert.equal(seal(0), 29);
  assert.throws(() => ctx.tx(() => { marks.takeOut(all); throw new Error('stop'); }), /stop/);
  assert.deepEqual(ids(marks.each(sheets[0])), all);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM strokes WHERE canvas_id = ?').get(sheets[0]).n, 1);
  assert.equal(marksOf(ctx.db), marks);
});

test('a canvas counts what its marks really take up, and ends at nothing when all are gone', () => {
  const { ctx, sheets, marks, ids, seal } = site();
  ctx.db.prepare('UPDATE canvases SET bytes = 30 * 60, total_bytes = 30 * 60, stroke_count = 30').run();
  const bytes = () => ctx.stmts.getCanvasById.get(sheets[0]).total_bytes;
  seal(0);
  const block = ctx.db.prepare('SELECT * FROM mark_blocks').get();
  assert.equal(bytes(), block.bytes);
  assert.ok(block.bytes >= block.data.length + block.sums.length);
  const all = ids(marks.each(sheets[0]));
  const rows = marks.byIds(all);
  ctx.tx(() => marks.takeOut(all.slice(0, 7)));
  ctx.tx(() => marks.takeOut(all));
  assert.equal(bytes(), rows.reduce((n, r) => n + r.bytes, 0));
});
