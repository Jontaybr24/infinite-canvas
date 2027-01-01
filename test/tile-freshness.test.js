// A tile on screen must end up holding every stroke the server has, whatever the network did meanwhile.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCamera } from '../public/js/camera.js';
import { createTileStore } from '../public/js/tiles.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } });
const makeCanvas = (w = 512, h = 512) => ({ width: w, height: h, getContext: () => ctx });

function mark(id, x = 40, y = 40, extra = {}) {
  const pts = [{ x, y, p: 0.5 }, { x: x + 30, y: y + 20, p: 0.5 }];
  return {
    id, seq: id, brush: 'pen', color: '#18181b', opacity: 1, width: 6, seed: 1, ox: x, oy: y, q: 0.125,
    pts: toBase64(encodePoints(pts, x, y, 0.125)), ...extra,
  };
}
const boxOf = (s) => ({ minx: s.ox - 3, maxx: s.ox + 33, miny: s.oy - 3, maxy: s.oy + 23 });

function setup(fetchTileFn) {
  let ready = 0;
  const store = createTileStore(() => { ready++; }, { fetchTileFn, makeCanvas });
  const cam = createCamera();
  cam.setView(200, 200, 0);
  store.setCanvasId(1);
  let now = 100;
  const frame = async () => {
    store.drawVisible(ctx, cam, 300, 300, 1, now += 16, false);
    await wait(5);
    store.drawVisible(ctx, cam, 300, 300, 1, now += 16, false);
  };
  const ids = () => store.getLoadedStrokes().map((s) => s.id).sort((a, b) => a - b);
  return { store, cam, frame, ids, readyCount: () => ready };
}

test('a tile whose request failed asks to be drawn again and is fetched once more', async () => {
  let calls = 0;
  const t = setup(async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 503, data: null };
    if (calls === 2) throw new Error('network down');
    return { ok: true, data: { rev: 1, complete: true, strokes: [mark(1)], echoes: [] } };
  });
  await t.frame();
  assert.deepEqual(t.ids(), []);
  const before = t.readyCount();
  for (let i = 0; i < 40 && t.ids().length === 0; i++) {
    await wait(60);
    if (t.readyCount() > before) await t.frame();
  }
  assert.deepEqual(t.ids(), [1], 'the drawing appears without anybody touching the canvas');
  assert.ok(calls <= 5, `retries wait between attempts (${calls} calls)`);
});

test('strokes missed while the live connection was down are fetched after it comes back', async () => {
  const server = [mark(1)];
  const t = setup(async () => ({ ok: true, data: { rev: server.length, complete: true, strokes: server.slice(), echoes: [] } }));
  await t.frame();
  assert.deepEqual(t.ids(), [1]);
  server.push(mark(2, 90, 90));
  t.store.markStale();
  await t.frame();
  assert.deepEqual(t.ids(), [1, 2]);
});

test('a stroke that arrives live while its tile is loading is kept, and a removed one stays away', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const t = setup(async () => {
    await gate;
    return { ok: true, data: { rev: 1, complete: true, strokes: [mark(1), mark(2, 80, 80)], echoes: [] } };
  });
  await t.frame();
  const late = mark(3, 120, 60);
  t.store.applyStroke(late, boxOf(late));
  t.store.applyRemove([2], [boxOf(mark(2, 80, 80))]);
  release();
  await wait(5);
  await t.frame();
  assert.deepEqual(t.ids(), [1, 3]);
});

test('drawings added to another face are there when you go back to it', async () => {
  const sheets = { 1: [mark(1)], 2: [mark(50)] };
  const t = setup(async (cid) => ({ ok: true, data: { rev: 1, complete: true, strokes: sheets[cid].slice(), echoes: [] } }));
  await t.frame();
  t.store.setCanvasId(2);
  await t.frame();
  const late = mark(60, 90, 90);
  sheets[1].push(late);
  t.store.noteOtherSheet(1, [boxOf(late)]);
  t.store.setCanvasId(1);
  await t.frame();
  assert.deepEqual(t.ids(), [1, 60]);
});

test('a picture counts as settled only when nothing is half painted and nothing newer is on its way', async () => {
  const server = Array.from({ length: 200 }, (_, i) => mark(i + 1, 20 + i, 30));
  const strokes = new WeakMap(); // what was painted on each canvas
  const slow = (w = 512, h = 512) => {
    const c = { width: w, height: h };
    const own = new Proxy({}, {
      get: (t, k) => (k === 'stroke' ? () => { strokes.set(c, (strokes.get(c) || 0) + 1); const until = performance.now() + 0.2; while (performance.now() < until); } : k in t ? t[k] : () => ({ addColorStop() {} })),
      set: (t, k, v) => { t[k] = v; return true; },
    });
    c.getContext = () => own;
    made.push(c);
    return c;
  };
  const made = [];
  let gate = Promise.resolve();
  const store = createTileStore(() => {}, { fetchTileFn: async (_c, _z, x, y) => { await gate; return { ok: true, data: { rev: 1, complete: true, strokes: x === 0 && y === 0 ? server.slice() : [], echoes: [] } }; }, makeCanvas: slow });
  const cam = createCamera();
  cam.setView(200, 200, 0);
  store.setCanvasId(1);
  let now = 100;
  const frames = async () => { let n = 0; for (; n < 400; n++) { store.drawVisible(ctx, cam, 300, 300, 1, now += 16, false); if (store.isSettled()) break; await wait(1); } return n; };
  const n = await frames();
  assert.ok(n > 3 && n < 400, `took ${n} frames`);
  assert.ok(Math.max(...made.map((c) => strokes.get(c) || 0)) >= server.length, 'all of it is painted');

  let open;
  gate = new Promise((r) => { open = r; });
  server.push(mark(500, 60, 60));
  store.setCanvasId(2);
  store.noteOtherSheet(1, [boxOf(mark(500, 60, 60))]);
  store.setCanvasId(1);
  for (let i = 0; i < 5; i++) { store.drawVisible(ctx, cam, 300, 300, 1, now += 16, false); await wait(1); }
  assert.equal(store.isSettled(), false, 'somebody drew here while another canvas was open');
  open();
  assert.ok(await frames() < 400);
  assert.ok(store.getLoadedStrokes().some((s) => s.id === 500));
  store.setCanvasId(null);
});
