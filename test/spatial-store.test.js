// The in-memory stroke store: same answers as the database, changed in place, never rebuilt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { LIMITS, parseConfig } from '../src/config.js';
import { createSpatialManager } from '../src/spatial-index.js';
import { startCanvas } from '../src/canvases.js';
import { addStroke, formatPublicStroke, removeStrokes, restoreStrokes } from '../src/strokes.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { decodeBinaryTile, decodeDeduplicatedTileBatch, encodeBinaryTile } from '../public/shared/tile-bin.js';

const NOW = 1_700_000_000_000;

function site() {
  const db = openDb(':memory:');
  const config = parseConfig({}, { canvasMaxBytes: 50_000_000 });
  const { canvas } = startCanvas(db, { title: 'Store' }, NOW, config);
  let n = 0;
  const draw = (x, y, { size = 60, zoom = 1, color = '#336699', brush = 'pen' } = {}) => {
    const q = 1 / (8 * zoom);
    const pts = Array.from({ length: 24 }, (_, i) => ({ x: x + (size * i) / 23, y: y + Math.sin(i / 3) * size * 0.3, p: 0.5 }));
    n += 1;
    const res = addStroke(db, {
      canvasId: canvas.id, sessionId: 's', painterKey: 'p', ipKey: 'i', isMaster: true, nowMs: NOW + n, config,
      payload: { brush, color, opacity: 0.6, width: 3 / zoom, seed: n * 77, ox: x, oy: y, q, zoom, pts: toBase64(encodePoints(pts, x, y, q)) },
    });
    assert.ok(res.ok, res.error);
    return res.stroke.id;
  };
  const row = () => db.stmts.getCanvasById.get(canvas.id);
  const tile = (z, x, y) => decodeDeduplicatedTileBatch(db.spatial.tileBatch(row(), z, [{ x, y }], LIMITS))[0].tile;
  const ids = (z = 0, x = 0, y = 0) => tile(z, x, y).strokes.map((s) => s.id);
  return { db, canvas, draw, row, tile, ids, builds: () => db.spatial.getStats().buildsFor(canvas.id) };
}

test('a packed tile holds the same bytes as the plain encoder gives for the database rows', () => {
  const { db, draw, row } = site();
  for (let i = 0; i < 300; i++) {
    draw(20 + (i * 37) % 400, 20 + (i * 53) % 400, { size: 60 + (i % 7) * 30, color: `#${(0x100000 + i * 4099).toString(16)}`, brush: ['pen', 'neon', 'chalk'][i % 3] });
  }
  const bytes = db.spatial.tileBytes(row(), 0, 0, 0, LIMITS, { skipEchoes: true, skipCover: true });
  const rows = db.db.prepare('SELECT * FROM strokes ORDER BY id').all();
  assert.equal(decodeBinaryTile(bytes).strokes.length, 300);
  assert.deepEqual(Buffer.from(bytes), Buffer.from(encodeBinaryTile({ rev: row().rev, complete: false, strokes: rows.map(formatPublicStroke) })));
});

test('hundreds of new strokes, removals and restores never rebuild a sheet', () => {
  const { db, draw, ids, builds } = site();
  const first = draw(50, 50);
  assert.deepEqual(ids(), [first]);
  const more = Array.from({ length: 700 }, (_, i) => draw(10 + (i % 40) * 10, 10 + Math.floor(i / 40) * 20));
  assert.deepEqual(ids(), [first, ...more]);
  const gone = [more[3], more[600]];
  removeStrokes(db, { ids: gone, nowMs: NOW, limits: LIMITS });
  assert.deepEqual(ids(), [first, ...more].filter((id) => !gone.includes(id)));
  restoreStrokes(db, { ids: gone, nowMs: NOW, limits: LIMITS });
  assert.deepEqual(ids(), [first, ...more]);
  assert.equal(builds(), 1);
});

test('strokes drawn, removed or hidden while a sheet is being loaded are not lost', async () => {
  const { db, canvas, draw, row, tile, ids } = site();
  const old = Array.from({ length: 1300 }, (_, i) => draw(10 + (i % 40) * 10, 10 + (i % 25) * 15));
  const loading = db.spatial.ready(row());
  assert.ok(loading, 'nothing has asked for this sheet yet');
  await new Promise((r) => { setImmediate(r); });
  removeStrokes(db, { ids: [old[0], old[1299]], nowMs: NOW, limits: LIMITS });
  db.stmts.updateStrokeFlag.run('nsfw', 'test', 1, old[1]);
  db.stmts.bumpCanvasRev.run(canvas.id);
  db.spatial.onFlagsUpdated(canvas.id, [{ id: old[1], f: 1 }], row().rev);
  const late = draw(30, 30);
  await loading;
  assert.equal(db.spatial.ready(row()), null);
  assert.deepEqual(ids(), [...old.slice(1, 1299), late]);
  assert.equal(tile(0, 0, 0).strokes[0].f, 1);
});

test('a crowded area keeps its largest strokes, and a tile that hides something never says it is complete', () => {
  const { db, draw, row, tile } = site();
  const sizes = Array.from({ length: 500 }, (_, i) => 40 + ((i * 271) % 500) / 3);
  const drawn = sizes.map((size) => ({ id: draw(60, 100, { size }), size }));
  const largest = drawn.sort((a, b) => b.size - a.size).slice(0, 120).map((s) => s.id).sort((a, b) => a - b);
  const few = decodeBinaryTile(db.spatial.tileBytes(row(), 0, 0, 0, LIMITS, { maxStrokes: 120 }));
  assert.deepEqual(few.strokes.map((s) => s.id), largest);
  assert.equal(few.complete, false);
  assert.equal(tile(0, 0, 0).complete, true);
  draw(120, 120, { size: 0.2, zoom: 64 });
  assert.equal(tile(0, 0, 0).complete, false);
});

test('removing the fine art under a large stroke also takes its cover away', () => {
  const { db, draw, tile } = site();
  const fine = draw(100, 100, { size: 4, zoom: 32 });
  const large = draw(40, 100, { size: 300, zoom: 0.5 });
  const cover = () => tile(0, 0, 0).strokes.find((s) => s.id === large).cover;
  assert.ok(cover());
  removeStrokes(db, { ids: [fine], nowMs: NOW, limits: LIMITS });
  assert.equal(cover(), undefined);
  restoreStrokes(db, { ids: [fine], nowMs: NOW, limits: LIMITS });
  assert.ok(cover());
});

test('a hidden stroke stays hidden when it is taken away, the canvas closes, and it comes back', () => {
  const { db, canvas, draw, tile, row } = site();
  const id = draw(50, 50);
  draw(90, 90);
  db.stmts.updateStrokeFlag.run('nsfw', 'test', 1, id);
  db.stmts.bumpCanvasRev.run(canvas.id);
  db.spatial.onFlagsUpdated(canvas.id, [{ id, f: 1 }], row().rev);
  removeStrokes(db, { ids: [id], nowMs: NOW, limits: LIMITS });
  db.stmts.closeCanvas.run(NOW, 'master', canvas.id, canvas.id);
  assert.equal(tile(0, 0, 0).strokes.length, 1);
  restoreStrokes(db, { ids: [id], nowMs: NOW, limits: LIMITS });
  assert.equal(tile(0, 0, 0).strokes[0].f, 1);
});

test('sheets nobody looks at make room when memory gets short', () => {
  const { db, canvas } = site();
  const spatial = createSpatialManager(db.db, db.stmts, { maxPackBytes: 100_000 });
  const sheets = Array.from({ length: 12 }, (_, i) => Number(db.stmts.insertChildSheet
    .run('S', 'open', NOW, null, null, null, 1e6, canvas.id, `cube-${i}`).lastInsertRowid));
  for (const id of [...sheets, sheets[0]]) spatial.tileBatch(db.stmts.getCanvasById.get(id), 0, [{ x: 0, y: 0 }], LIMITS);
  const { indexedBytes, indexedSheets, buildsFor } = spatial.getStats();
  assert.ok(indexedBytes <= 100_000 && indexedSheets >= 1 && indexedSheets < 12, `${indexedSheets} sheets, ${indexedBytes} bytes`);
  assert.equal(buildsFor(sheets[0]), 2, 'read again when it is needed');
  spatial.clear();
});
