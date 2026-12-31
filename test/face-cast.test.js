// 3D drawings on the flat faces: where they land, how they join a face's own strokes, and what the server sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { landingMatrix, matToQuat, quatMul, quatAxisAngle } from '../public/shared/solids.js';
import { FACE_UNIT, getShape, projectFace, facing } from '../public/shared/space-layout.js';
import { quatToMat } from '../public/shared/solids.js';
import { createCamera } from '../public/js/camera.js';
import { joinDives } from '../public/js/dive-layer.js';
import { castDive, castId, castMark, createFaceCast, sourceId } from '../public/js/face-cast.js';
import { createSolidState } from '../public/js/solid-state.js';
import { createTileStore } from '../public/js/tiles.js';

const Q = 0.125;
const cube = getShape('cube');
const wait = (ms = 15) => new Promise((r) => { setTimeout(r, ms); });
const viewOf = (face, d = 0) => ({ r: matToQuat(landingMatrix(face)), d });
const mark = (id, pts, view, extra = {}) => ({
  id, brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1, ox: pts[0][0], oy: pts[0][1], q: Q, view,
  pts: toBase64(encodePoints(pts.map(([x, y]) => ({ x, y, p: 0.6 })), pts[0][0], pts[0][1], Q)), ...extra,
});
const spots = (s) => s._pts.map((p) => [Math.round(p.x * 100) / 100 + 0, Math.round(p.y * 100) / 100 + 0]);

test('a mark shows on the face it was drawn towards as it was drawn, and turned on the others', () => {
  const pts = [[100, 50], [200, -30]];
  for (const name of ['flat', 'tetrahedron', 'cube', 'icosahedron']) {
    for (const face of getShape(name).faces) {
      for (const d of [0, -900, 700]) assert.deepEqual(spots(castMark(mark(1, pts, viewOf(face, d)), face)), pts, `${name} ${face.index}`);
    }
  }
  // Seen through the opposite side it is mirrored, and through a side face only its depth is left
  const front = mark(1, pts, viewOf(cube.faces[0], -720));
  const opposite = cube.faces.find((f) => f.n[2] > 0.99);
  assert.deepEqual(spots(castMark(front, opposite)), pts.map(([x, y]) => [-x, y]));
  const side = cube.faces.find((f) => Math.abs(f.n[0]) > 0.99);
  const [a, b] = spots(castMark(front, side));
  assert.equal(a[0], b[0]);
  assert.equal(Math.abs(a[0]), 720);
  assert.deepEqual([a[1], b[1]], [50, -30]);
});

test('a Z-Axis line of one face runs on the others exactly where the turning shape shows it', () => {
  const slice = (id, x, zoom) => {
    const q = Q / zoom;
    return { ...mark(id, [[x, 10], [x + 40, 10]]), q, face: 0, dive: 1, pts: toBase64(encodePoints([{ x, y: 10, p: 0.5 }, { x: x + 40, y: 10, p: 0.5 }], x, 10, q)) };
  };
  const [line] = joinDives([slice(1, 0, 1), slice(2, 40, 2)], cube);
  for (const face of cube.faces.slice(1)) {
    const seen = castDive(line, cube, face);
    const at = projectFace(cube.faces[0], quatToMat(facing('cube', face.index)), FACE_UNIT, 0, 0);
    seen._pts.forEach((p, i) => {
      const [u, v] = [line.uv[i * 2], line.uv[i * 2 + 1]];
      const depth = line.from + (line.to - line.from) * i;
      assert.ok(Math.hypot(p.x - (at.x + u * at.ux + v * at.vx + depth * at.dx), p.y - (at.y + u * at.uy + v * at.vy + depth * at.dy)) < 1e-3);
    });
  }
});

function ctx() {
  return new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set(t, k, v) { t[k] = v; return true; } });
}

async function face3(sheets, extra = {}) {
  const solidState = createSolidState({ solid: 'cube', face: 3 });
  solidState.setRootCanvas({ id: 1, sheets });
  const own = { ...mark(500, [[0, 0], [50, 0]]), view: undefined };
  const store = createTileStore(null, {
    fetchTileFn: async (_c, z, x, y) => ({ ok: true, data: { rev: 1, complete: true, echoes: [], strokes: z === 0 && x === 0 && y === 0 ? [own] : [] } }),
    makeCanvas: () => ({ width: 0, height: 0, getContext: ctx }),
  });
  const asked = [];
  const answer = { all: true, strokes: [mark(400, [[10, 10], [60, 10]], viewOf(cube.faces[3])), mark(600, [[10, 20], [60, 20]], viewOf(cube.faces[3]), { f: 1 })], ...extra };
  const cast = createFaceCast({
    solidState, tiles: store, onChange() {}, dives: { want() {}, lines: () => [] },
    load: async (sheet, at) => { asked.push([sheet, at.face]); return { ok: true, data: answer }; },
  });
  store.setExtra(cast.strokesFor);
  const cam = createCamera();
  const draw = () => {
    cast.look(cam, 400, 300);
    store.setCanvasId(solidState.activeSheetId() ?? cast.blankId());
    store.drawVisible(ctx(), cam, 400, 300, 1, 100, false);
  };
  const ids = () => store.getLoadedStrokes().map((s) => s.id).sort();
  return { solidState, cast, store, cam, draw, ids, asked };
}

test('marks join the strokes of a face in the order they were drawn, live, and leave again', async () => {
  const t = await face3([{ face: 'cube-3', id: 7 }, { face: 'cube-space', id: 9 }]);
  t.draw(); await wait(); t.draw(); await wait();
  assert.deepEqual(t.asked, [[9, 3]]);
  assert.deepEqual(t.ids(), [400, 500, 600], 'they go by the numbers of the 3D marks');
  const inTiles = [...t.store.getStrokeRecords()].map((s) => s.id);
  assert.deepEqual(inTiles.sort((a, b) => a - b), [castId(400, 3), 500, castId(600, 3)]);
  assert.equal(sourceId(castId(400, 19)), 400);

  t.cast.onLiveEvent('stroke', 9, { stroke: mark(700, [[5, 5], [9, 9]], viewOf(cube.faces[3])) });
  t.cast.onLiveEvent('remove', 9, { ids: [400] });
  t.cast.onLiveEvent('flags', 9, { updates: [{ id: 600, f: 0 }] });
  await wait();
  assert.deepEqual(t.ids(), [500, 600, 700]);
  assert.equal([...t.store.getStrokeRecords()].find((s) => s.id === castId(600, 3)).f, 0);

  // The next face shows them from its own side, without asking the server again
  t.solidState.setFace(2, t.cam);
  t.draw(); await wait(); t.draw();
  assert.equal(t.asked.length, 1);
  assert.deepEqual(t.ids(), [600, 700], 'also on a face nobody has drawn on yet');
  t.solidState.setSolid('flat', t.cam);
  t.draw(); await wait(); t.draw();
  assert.ok(!t.ids().includes(600), 'marks around the cube stay with the cube');
});

test('the server finds what is seen through a face, however far away it is', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-cast-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  try {
    const { canvas: root } = startCanvas(app.dbCtx, { title: 'T', closesAt: null }, Date.now(), app.config);
    const base = `http://127.0.0.1:${(await app.listen(0, '127.0.0.1')).port}`;
    const post = async (stroke) => {
      const res = await fetch(`${base}/api/canvases/${root.id}/strokes`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(stroke) });
      assert.equal(res.status, 201);
      return res.json();
    };
    const tilted = { r: quatMul(quatAxisAngle(0, 1, 0, 0.7), viewOf(cube.faces[2]).r), d: 4000 };
    const saved = [];
    for (const view of [viewOf(cube.faces[2], 90000), tilted, viewOf(cube.faces[4], 0)]) saved.push(await post({ ...mark(0, [[300, 0], [420, 30]], view), id: undefined, face: 'cube-space' }));
    const sheet = saved[0].canvasId;
    const get = async (q) => { const res = await fetch(`${base}/api/canvases/${sheet}/space?${q}`); return { status: res.status, json: await res.json() }; };
    const whole = await get('face=2&x=0&y=0&r=10');
    assert.equal(whole.json.all, true);
    assert.deepEqual(whole.json.strokes.map((s) => s.id), saved.map((s) => s.stroke.id));
    assert.ok(whole.json.strokes.every((s) => s.view && !('session_id' in s) && !('ip_key' in s)));

    // Far from 0, 0 a mark belongs to an X, Y of its own, and every face shows it around there
    const far = whole.json.strokes[0];
    assert.ok(Math.hypot(...far.view.a) > 80000, JSON.stringify(far.view.a));
    assert.equal(whole.json.strokes[2].view.a, undefined);

    // With many strokes only those behind the asked part of the face are sent
    app.dbCtx.db.prepare('UPDATE canvases SET stroke_count = 99999 WHERE id = ?').run(sheet);
    for (const face of cube.faces) {
      const [p] = castMark(far, face, 'cube')._pts;
      assert.ok(Math.hypot(p.x - far.view.a[0], p.y - far.view.a[1]) < 500, `face ${face.index}`);
      const near = await get(`face=${face.index}&x=${p.x}&y=${p.y}&r=100`);
      assert.equal(near.json.all, false);
      assert.ok(near.json.strokes.some((s) => s.id === far.id), 'far away, but seen');
    }
    const [p] = castMark(whole.json.strokes[2], cube.faces[2], 'cube')._pts;
    assert.ok((await get(`face=2&x=${p.x}&y=${p.y}&r=100`)).json.strokes.some((s) => s.id === saved[2].stroke.id));
    assert.equal((await get('face=2&x=-900000&y=0&r=100')).json.strokes.length, 0);
    for (const bad of ['face=6&x=0&y=0&r=1', 'face=1.5&x=0&y=0&r=1', 'face=1&x=a&y=0&r=1', 'face=1&x=0&y=0&r=0', 'face=&x=0&y=0&r=1']) assert.equal((await get(bad)).status, 400, bad);
    assert.equal((await fetch(`${base}/api/canvases/${root.id}/space?face=1&x=0&y=0&r=1`)).status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
