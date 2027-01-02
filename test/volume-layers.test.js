// The pictures on the walls of the volume: live changes, how much memory they take, long moves, and the
// pointer and keyboard in front of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encodePoints } from '../public/shared/codec.js';
import { decodeFaceStroke } from '../public/js/face-textures.js';
import { createSpaceLayer } from '../public/js/space-layer.js';
import { createVolumeControls } from '../public/js/volume-controls.js';
import { createVolumeLayers } from '../public/js/volume-layers.js';

function makeCanvas(width, height) {
  const log = [];
  const ctx = new Proxy({ log }, {
    get(t, k) { return k in t ? t[k] : k === 'stroke' ? () => log.push(t.strokeStyle) : () => {}; },
    set(t, k, v) { t[k] = v; return true; },
  });
  return { width, height, log, getContext: () => ctx };
}
const AT = { x: 0, y: 0, z: 0, half: 500, crop: 1000, scale: 1, still: false };
const LINE = [[-300, 0], [0, 40], [300, 200]];
function raw(id, color, { f = 0, t = null, pts = LINE } = {}) {
  const list = pts.map(([x, y]) => ({ x, y, p: 0.5 }));
  return { id, brush: 'pen', color, opacity: 1, width: 4, seed: 1, ox: list[0].x, oy: list[0].y, q: 0.125, f, t, ptsBytes: encodePoints(list, list[0].x, list[0].y, 0.125) };
}

function setup(strokes, { faces = [0], filter = { hideFlagged: true, maxTimeMs: null } } = {}) {
  const requests = [];
  const answers = [];
  const ids = { root: 10 };
  const layers = createVolumeLayers({
    makeCanvas, onDirty() {}, getFilter: () => filter, solidState: { sheetIdFor: (_n, f) => ids.root + f },
    fetchBatch: (items) => { requests.push(items); return new Promise((ok) => { answers.push(() => ok({ ok: true, data: items.map((it) => ({ key: it.key, tile: { strokes: strokes() } })) })); }); },
  });
  const frame = (at = AT, opts = {}) => layers.prepare('cube', faces, at, { fine: 0, budgetMs: 50, ...opts });
  const reply = async () => { while (answers.length > 0) answers.shift()(); await new Promise((r) => { setTimeout(r, 0); }); };
  const seen = (f = 0) => (layers.get('cube', f)?.sheets || []).flatMap((s) => (s.canvas ? s.canvas.log : []));
  const load = async () => { frame(); await reply(); for (let i = 0; i < 50 && frame(); i++); };
  return { layers, ids, filter, requests, frame, reply, seen, load };
}

test('the drawings of the screen stand in for the server only as far as the screen goes', async () => {
  const inSight = raw(1, '#00aa00'), below = raw(2, '#ff0000', { pts: [[0, 430], [200, 470]] });
  const open = { ...AT, half: 200, spare: 2.6, crop: Infinity }; // smaller walls, but they go on past their edges
  for (const [reach, asks, colors] of [[Infinity, 0, ['#00aa00']], [400, 1, ['#00aa00', '#ff0000']]]) {
    const t = setup(() => [inSight, below]);
    t.layers.give('cube', 0, AT, [decodeFaceStroke(inSight)], 4, reach);
    for (let i = 0; i < 50 && t.frame(); i++);
    assert.deepEqual(t.seen(), ['#00aa00'], 'the first picture comes from the page');
    assert.equal(t.requests.length, 0);
    t.frame(open);
    await t.reply();
    for (let i = 0; i < 50 && t.frame(open); i++);
    assert.equal(t.requests.length, asks);
    assert.deepEqual(t.seen().sort(), colors);
  }
});

test('hidden and removed art leaves the walls at once, whatever else is on its way', async () => {
  const t = setup(() => [raw(1, '#00aa00'), raw(2, '#ff0000'), raw(3, '#0000ff')]);
  t.frame();
  t.layers.onLiveEvent('flags', 10, { updates: [{ id: 2, f: 1 }] }); // while it is loading
  await t.reply();
  for (let i = 0; i < 50 && t.frame(); i++);
  assert.deepEqual(t.seen(), ['#00aa00', '#0000ff']);
  t.layers.onLiveEvent('remove', 10, { ids: [3] });
  assert.deepEqual(t.seen(), [], 'gone before anything is painted again');
  assert.equal(t.layers.bytes, 0, 'and its memory with it');
  for (let i = 0; i < 50 && t.frame(); i++);
  assert.deepEqual(t.seen(), ['#00aa00']);
  // Safe Mode off and on again
  t.filter.hideFlagged = false;
  t.layers.refresh(false);
  for (let i = 0; i < 50 && t.frame(); i++);
  assert.deepEqual(t.seen(), ['#00aa00', '#ff0000']);
  t.filter.hideFlagged = true;
  t.layers.refresh(true);
  assert.deepEqual(t.seen(), []);
  assert.equal(t.requests.length, 1, 'all of it without asking the server again');
});

test('live strokes: a restored one goes back to its place, and what is far away does not disturb a wall', async () => {
  const t = setup(() => [raw(1, '#00aa00'), raw(2, '#ff0000'), raw(3, '#0000ff')]);
  await t.load();
  t.layers.onLiveEvent('remove', 10, { ids: [2] });
  t.layers.onLiveEvent('restore', 10, { strokes: [raw(2, '#ff0000')] });
  for (let i = 0; i < 50 && t.frame(); i++);
  assert.deepEqual(t.seen(), ['#00aa00', '#ff0000', '#0000ff'], 'in the order they were drawn');
  const before = t.layers.get('cube', 0);
  t.layers.onLiveEvent('stroke', 10, { stroke: raw(4, '#111111', { pts: [[90000, 0], [90100, 50]] }) });
  t.layers.onLiveEvent('remove', 10, { ids: [777] });
  assert.equal(t.frame(), false, 'nothing to do');
  assert.equal(t.layers.get('cube', 0), before);
  t.layers.onLiveEvent('stroke', 10, { stroke: raw(5, '#222222') });
  for (let i = 0; i < 50 && t.frame(); i++);
  assert.equal(t.seen().at(-1), '#222222');
});

test('a time bar that keeps running still gets its pictures finished', async () => {
  const many = Array.from({ length: 60 }, (_, i) => raw(i + 1, `#0000${(16 + i).toString(16)}`, { t: i }));
  const t = setup(() => many);
  await t.load();
  assert.equal(t.seen().length, 60);
  const first = t.layers.get('cube', 0);
  for (let i = 0; i < 200 && t.layers.get('cube', 0) === first; i++) {
    t.filter.maxTimeMs = 30;
    t.layers.refresh(false);
    t.frame(AT, { budgetMs: 0 }); // each frame has time for a small part only
  }
  assert.notEqual(t.layers.get('cube', 0), first);
  assert.equal(t.seen().length, 31);
});

test('a long move asks once at a time and shows something new on the way', async () => {
  const t = setup(() => [raw(1, '#00aa00')]);
  await t.load();
  const start = t.layers.get('cube', 0);
  for (let i = 1; i <= 10; i++) t.frame({ ...AT, x: i * 40 }); // the answer takes ten frames
  assert.equal(t.requests.length, 2, 'the first look and one for the move');
  await t.reply();
  for (let i = 0; i < 5; i++) t.frame({ ...AT, x: 400 });
  assert.notEqual(t.layers.get('cube', 0), start);
  await t.reply();
  for (let i = 0; i < 50 && t.frame({ ...AT, x: 400 }); i++);
  assert.equal(t.layers.get('cube', 0).x, 400, 'and ends where it should');
  const before = t.requests.length;
  for (let i = 1; i <= 20; i++) t.frame({ ...AT, x: i * 9000 }); // a place far away was typed in
  assert.equal(t.requests.length, before + 1);
});

test('the walls keep to their memory, and never show the canvas that was there before', async () => {
  const wide = (id) => raw(id, '#00aa00', { pts: [[-2000, -2000], [2000, 2000], [-2000, 2000]] });
  const t = setup(() => [wide(1), raw(2, '#ff0000'), raw(3, '#0000ff', { pts: [[-90, -90], [90, 90]] })], { faces: [0, 1, 2, 3, 4, 5] });
  const at = { ...AT, scale: 4 };
  t.frame(at);
  await t.reply();
  for (let i = 0; i < 50 && t.frame(at); i++);
  assert.ok(t.layers.bytes > 10e6 && t.layers.bytes <= 73 * 1024 * 1024, `${t.layers.bytes}`);
  const px = (f) => t.layers.get('cube', f).sheets[0].px;
  assert.ok(px(0) > px(1), 'the face in front is the finest');
  t.ids.root = 50; // the owner started another canvas
  assert.equal(t.layers.get('cube', 0), null);
});

test('a 3D stroke of your own can be erased once it is saved, and never shows up on another shape', () => {
  let sheet = 7;
  const layer = createSpaceLayer({ sheetId: () => sheet, onChange() {} });
  layer.start();
  const own = { ...raw(0, '#000000', { pts: [[-9000, 0], [9000, 0]] }), view: { r: [0, 0, 0, 1], d: 0 } };
  own.pts = Buffer.from(own.ptsBytes).toString('base64');
  layer.addOptimistic('local-1', own);
  const seen = () => layer.marks[0].id;
  assert.equal(seen(), 'local-1');
  layer.confirmOptimistic('local-1', { ...own, id: 12 }, 7);
  assert.equal(seen(), 12);
  // Saved only after the person went on to another shape
  sheet = 8;
  layer.start();
  layer.confirmOptimistic('local-2', { ...own, id: 13 }, 7);
  assert.deepEqual(layer.marks.map((x) => x.id), []);
});

test('volume controls: a trackpad moves, a third finger does not jump, and nothing turns under a stroke', () => {
  const on = {};
  const stageEl = { style: {}, addEventListener: (k, fn) => { on[k] = fn; }, getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} };
  const did = [];
  const view = new Proxy({ isOn: true, isFree: true, flies: false, landing: false, flying: false, face: 0 }, { get: (t, k) => (k in t ? t[k] : (...a) => { did.push([k, ...a]); return k === 'faceCount' ? 6 : -1; }) });
  const brush = { on: false, painting: false, wheel: () => false };
  const old = Object.fromEntries(['window', 'document'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  globalThis.window = { addEventListener: (k, fn) => { on[k] = fn; } };
  globalThis.document = { activeElement: null };
  try {
    const controls = createVolumeControls({ stageEl, view, renderer: { size: { vw: 800, vh: 600 } }, getBrush: () => brush });
    const names = () => did.splice(0).map(([k]) => k).filter((k) => !['hold', 'setLit', 'faceCount'].includes(k));
    const wheel = (deltaX, deltaY) => on.wheel({ deltaX, deltaY, deltaMode: 0, clientX: 1, clientY: 1, preventDefault() {} });
    wheel(0, 7.5);
    assert.deepEqual(names(), ['pan'], 'straight down with two fingers is a move, also at the end of the canvas');
    wheel(0, 100);
    assert.deepEqual(names(), ['zoom']);

    const finger = (type, id, x, y) => on[type]({ type, target: stageEl, pointerId: id, button: 0, clientX: x, clientY: y, preventDefault() {} });
    finger('pointerdown', 1, 100, 100);
    finger('pointerdown', 2, 200, 100);
    finger('pointerdown', 3, 600, 500);
    finger('pointerup', 1, 100, 100);
    did.length = 0;
    finger('pointermove', 2, 201, 100);
    assert.ok(Math.abs(did.find(([k]) => k === 'zoom')[1] - 1) < 0.01, 'the two that are left start anew');
    assert.ok(Math.abs(did.find(([k]) => k === 'pan')[1]) < 2);
    finger('pointerup', 2, 0, 0);
    finger('pointerup', 3, 0, 0);

    Object.assign(brush, { on: true, painting: true });
    did.length = 0;
    const key = (k) => on.keydown({ key: k, code: k, target: { tagName: 'BODY' }, preventDefault() {}, stopImmediatePropagation() {} });
    for (const k of ['ArrowLeft', '+', '-']) key(k);
    controls.step(1);
    assert.deepEqual(names(), []);
    brush.painting = false;
    key('ArrowLeft');
    controls.step(1);
    assert.deepEqual(names(), ['rotate', 'release', 'show']);
  } finally {
    for (const [k, d] of Object.entries(old)) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});
