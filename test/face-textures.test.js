// Pictures on the turning solid: enough detail on the front face, painted in slices, never flagged art.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePoints } from '../public/shared/codec.js';
import { getSolid } from '../public/shared/solids.js';
import { createFaceTextures } from '../public/js/face-textures.js';

if (typeof globalThis.ImageData === 'undefined') globalThis.ImageData = class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } };

function makeCanvas(width, height) {
  const log = [];
  const ctx = new Proxy({ log }, {
    get(t, k) {
      if (k in t) return t[k];
      if (k === 'stroke') return () => log.push(t.strokeStyle);
      if (k === 'fillRect') return () => { log.length = 0; };
      if (k === 'drawImage') return (img) => { log.length = 0; if (img.ctx) log.push(...img.ctx.log); };
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  return { width, height, ctx, getContext: () => ctx };
}

function raw(id, color, f = 0) {
  const pts = [{ x: 0, y: 0, p: 0.5 }, { x: 300, y: 40, p: 0.5 }, { x: 380, y: 200, p: 0.5 }];
  return { id, brush: 'pen', color, opacity: 1, width: 1, seed: 1, ox: 0, oy: 0, q: 0.125, f, ptsBytes: encodePoints(pts, 0, 0, 0.125) };
}

function setup(strokes) {
  const cube = getSolid('cube');
  const requests = [];
  let answer;
  const tex = createFaceTextures({
    makeCanvas, getNsfwEnabled: () => true, getMaxTime: () => null,
    fetchFaceBatchFn: (items) => { requests.push(items); return new Promise((ok) => { answer = () => ok({ ok: true, data: items.map((it) => ({ key: it.key, tile: { rev: 1, strokes: strokes() } })) }); }); },
  });
  const state = { sheetIdFor: (_s, f) => 10 + f };
  const frame = () => tex.prepareVisible(cube, [0, 1], state, { unitPx: 500, hero: 0, now: 0 });
  const finish = () => { let n = 0; while (frame() && n++ < 200); return n; };
  const seen = (f) => tex.get(f, 'cube').canvas.ctx.log.slice();
  return { tex, requests, frame, finish, seen, reply: async () => { answer(); await new Promise((r) => setTimeout(r, 0)); } };
}

test('the face looked at closely is asked for in full detail and painted on a bigger canvas', async () => {
  const t = setup(() => [raw(1, '#00aa00')]);
  t.frame();
  assert.deepEqual(t.requests[0].map((i) => i.hero), [true, false]);
  assert.ok(t.tex.get(0, 'cube').canvas.width > t.tex.get(1, 'cube').canvas.width);
  await t.reply();
  t.finish();
  assert.deepEqual(t.seen(0), ['#00aa00']);
  assert.deepEqual(t.seen(1), ['#00aa00']);
});

test('a drawing flagged or removed while its face is loading, or later, disappears at once', async () => {
  const t = setup(() => [raw(1, '#00aa00'), raw(2, '#ff0000'), raw(3, '#0000ff')]);
  t.frame();
  t.tex.applyLiveEvent('flags', 10, { updates: [{ id: 2, f: 1 }] });
  await t.reply();
  t.finish();
  assert.deepEqual(t.seen(0), ['#00aa00', '#0000ff']);

  t.tex.applyLiveEvent('remove', 10, { ids: [3] });
  t.frame();
  assert.ok(!t.seen(0).includes('#0000ff'), 'gone in the very next frame');
  t.finish();
  assert.deepEqual(t.seen(0), ['#00aa00']);
  assert.deepEqual(t.seen(1), ['#00aa00', '#ff0000', '#0000ff'], 'other faces keep their own art');
});

test('a crowded face is painted over several frames instead of freezing one', async () => {
  const t = setup(() => Array.from({ length: 6000 }, (_, i) => raw(i + 1, '#00aa00')));
  t.frame();
  await t.reply();
  const t0 = performance.now();
  const more = t.frame();
  assert.ok(performance.now() - t0 < 60, 'one frame stays short');
  assert.equal(more, true);
  t.finish();
  assert.equal(t.seen(0).length, 6000);
});

test('every face can show its own zoom level, and is painted anew when that changes', () => {
  const cube = getSolid('cube');
  const asked = [];
  const tex = createFaceTextures({
    makeCanvas, getNsfwEnabled: () => true, getMaxTime: () => null,
    fetchFaceBatchFn: (items) => { asked.push(...items); return new Promise(() => {}); },
  });
  const units = [720, 90];
  tex.prepareVisible(cube, [0, 1], { sheetIdFor: (_s, f) => 10 + f }, { unitPx: (f) => units[f], hero: -1, now: 0 });
  assert.equal(asked.length, 2);
  const spans = () => asked.map((it) => it.span);
  assert.ok(Math.abs(spans()[0] / spans()[1] - 8) < 1e-6, 'eight times as far out shows eight times as much');
  units[1] = 45;
  tex.prepareVisible(cube, [0, 1], { sheetIdFor: (_s, f) => 10 + f }, { unitPx: (f) => units[f], hero: -1, now: 0 });
  assert.equal(asked.length, 3, 'only the changed one is asked for again');
});
