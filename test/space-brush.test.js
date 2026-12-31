import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { decodeSteps, encodePoints, encodeSteps, toBase64 } from '../public/shared/codec.js';
import { quatAxisAngle, quatMul } from '../public/shared/solids.js';
import {
  cleanView, placeInSpace, planeToSpace, spaceToPlane, viewBasis, viewDifference, viewFromQuery, viewToQuery,
} from '../public/shared/space-math.js';

const TILTED = quatMul(quatAxisAngle(1, 0, 0, 0.5), quatAxisAngle(0, 1, 0, 0.8));

const stroke = (pts, view, extra = {}) => {
  const q = 0.125;
  const o = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
  return {
    brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1, ox: o[0].x, oy: o[0].y, q,
    pts: toBase64(encodePoints(o, o[0].x, o[0].y, q)), face: 'cube-space', view, ...extra,
  };
};
const RUDE_WORD = [
  [[100, 100], [100, 170]], [[100, 100], [136, 100]], [[100, 134], [128, 134]],
  [[150, 100], [150, 152], [160, 170], [178, 170], [188, 152], [188, 100]],
  [[238, 108], [218, 100], [202, 118], [200, 135], [202, 154], [218, 170], [238, 162]],
  [[252, 100], [252, 170]], [[288, 100], [253, 136], [288, 170]],
];

async function withApp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-space-'));
  let now = 1_800_000_000_000;
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir, now: () => now });
  const { canvas: root } = startCanvas(app.dbCtx, { title: 'T', closesAt: null }, now, app.config);
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const jar = new Map();
  const call = async (method, url, body) => {
    now += 1000;
    const res = await fetch(base + url, {
      method,
      headers: {
        Origin: base,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, ...v] = c.split(';')[0].split('=');
      jar.set(k, v.join('='));
    }
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    await fn({ app, call, root, draw: (body) => call('POST', `/api/canvases/${root.id}/strokes`, body) });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('3D stroke math: plane and space round trip, depths, links and view distance', () => {
  const view = cleanView({ r: TILTED, d: -350.5 });
  const M = viewBasis(view);
  const back = spaceToPlane(M, planeToSpace(M, 12.5, -80, -350.5));
  [12.5, -80, -350.5].forEach((v, i) => assert.ok(Math.abs(back[i] - v) < 1e-6));

  const depths = [0, 4, 9.5, -300];
  assert.deepEqual([...decodeSteps(encodeSteps(depths, 0.125), 0.125, 4)], depths);
  assert.throws(() => decodeSteps(encodeSteps(depths, 0.125), 0.125, 3));

  const placed = placeInSpace([{ x: 0, y: 0 }, { x: 100, y: 0 }], view, [0, 100]);
  assert.ok(Math.abs(placed.radius - Math.hypot(100, 100) / 2) < 1e-6);

  const again = viewFromQuery(viewToQuery('cube', view, { x: 1, y: 2, z: 0 }));
  assert.ok(viewDifference(view, again) < 1e-6);
  assert.ok(Math.abs(again.d - view.d) < 1e-3);
  assert.ok(viewDifference(view, { r: [0, 0, 0, 1], d: 0 }) > 0.2);
  assert.equal(cleanView({ r: [1, 1, 1, 1], d: 0 }), null);
  assert.equal(cleanView({ r: TILTED, d: Infinity }), null);
});

test('3D strokes live in their own sheet, never on a face, and can be undone and restored', async () => {
  await withApp(async ({ app, call, root, draw }) => {
    const view = { r: TILTED, d: -200 };
    const flat = await draw(stroke([[0, 0], [200, 0]], view));
    assert.equal(flat.status, 201);
    assert.equal(flat.json.face, 'cube-space');
    assert.equal(flat.json.stroke.view.d, -200);
    const z = toBase64(encodeSteps([0, 2000], 0.125));
    const deep = await draw(stroke([[0, 0], [200, 0]], { ...view, z }));
    assert.equal(deep.status, 201);
    assert.ok(flat.json.me.ink - deep.json.me.ink > 5000, 'depth costs ink like length does');

    for (const [bad, why] of [
      [stroke([[0, 0], [9, 0]], { r: [1, 1, 1, 1], d: 0 }), 'not a rotation'],
      [stroke([[0, 0], [9, 0]], undefined), '3D sheet without a view'],
      [stroke([[0, 0], [9, 0]], view, { face: 'cube-1' }), 'a view on a face'],
      [stroke([[0, 0], [9, 0]], view, { face: undefined }), 'a view without a shape'],
      [stroke([[0, 0], [9, 0]], { ...view, z: toBase64(encodeSteps([0], 0.125)) }), 'too few depths'],
    ]) assert.equal((await draw(bad)).status, 400, why);

    const sheet = flat.json.canvasId;
    assert.notEqual(sheet, root.id);
    const near = `/api/canvases/${sheet}/space?x=0&y=0&z=0&dist=900`;
    assert.equal((await call('GET', near)).json.strokes.length, 2);
    assert.equal((await call('GET', `/api/canvases/${sheet}/space?x=90000&y=0&z=0&dist=900`)).json.strokes.length, 0);
    assert.equal((await call('GET', `/api/canvases/${root.id}/space?x=0&y=0&z=0&dist=900`)).status, 404);
    assert.equal((await call('GET', `/api/canvases/${sheet}/space?x=0&y=0&z=0`)).status, 400);
    assert.equal((await call('GET', `/api/canvases/${root.id}/tiles/0/0/0`)).json.strokes.length, 0);

    const id = deep.json.stroke.id;
    assert.equal((await call('DELETE', `/api/strokes/${id}`)).status, 200);
    assert.deepEqual((await call('GET', near)).json.strokes.map((s) => s.id), [flat.json.stroke.id]);
    await call('POST', '/master/login', { password: 'pw' });
    assert.equal((await call('POST', '/master/api/strokes/restore', { ids: [id] })).status, 200);
    const both = (await call('GET', near)).json.strokes;
    assert.equal(both.find((s) => s.id === id).view.z, z);

    const people = await call('GET', `/api/canvases/${root.id}/contributors`);
    assert.match(people.json.drawings[0].linkQuery, /^\?s=cube&.*&v=/);
    assert.equal(app.dbCtx.stmts.getCanvasById.get(sheet).stroke_count, 2);
  });
});

test('Safe Mode reads 3D strokes the way their artist saw them', async () => {
  await withApp(async ({ call, root, draw }) => {
    const view = { r: TILTED, d: -200 };
    const ids = [];
    for (const pts of RUDE_WORD) ids.push((await draw(stroke(pts, view))).json.stroke.id);
    const other = quatMul(quatAxisAngle(0, 1, 0, 1.4), TILTED);
    const line = await draw(stroke([[100, 90], [300, 90]], { r: other, d: -200 }, { color: '#dc2626' }));

    await call('POST', '/master/login', { password: 'pw' });
    const flagged = (await call('GET', `/master/api/canvases/${root.id}/flagged`)).json.items;
    assert.equal(flagged.length, 1);
    assert.deepEqual(flagged[0].strokeIds, ids);
    assert.equal(flagged[0].solid, 'cube');
    assert.ok(flagged[0].view && flagged[0].linkQuery.includes('&v='));

    const mine = (await call('GET', `/api/canvases/${root.id}/my-hidden`)).json.drawings;
    assert.equal(mine.length, 1);
    assert.ok(mine[0].view);
    const whole = (await call('GET', `/master/api/strokes/${ids[0]}/drawing`)).json.ids;
    assert.ok(ids.every((id) => whole.includes(id)));

    // Taking letters back shows the rest again.
    await call('DELETE', `/api/strokes/${ids[6]}`);
    await call('DELETE', `/api/strokes/${ids[5]}`);
    await call('DELETE', `/api/strokes/${ids[4]}`);
    assert.equal((await call('GET', `/master/api/canvases/${root.id}/flagged`)).json.items.length, 0);
    assert.equal(line.json.stroke.f, undefined);
  });
});

test('3D brush client: depth-aware thinning, packing within the size limit, and picking marks on screen', async () => {
  const { packStroke, simplifyDeep } = await import('../public/js/space-brush.js');
  const { makeSpaceMark } = await import('../public/js/space-layer.js');
  const { marksAt } = await import('../public/js/space-paint.js');
  const { decodePoints, fromBase64 } = await import('../public/shared/codec.js');
  const { readDepths } = await import('../public/shared/space-math.js');

  const flat = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0, z: 0, p: 0.5 }));
  assert.equal(simplifyDeep(flat, 0.3).length, 2, 'a straight line needs two points');
  const bent = flat.map((pt, i) => ({ ...pt, z: Math.abs(i - 25) }));
  assert.equal(simplifyDeep(bent, 0.3).length, 3, 'a bend that only exists in depth is kept');

  const meta = { brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1, startedAt: 0, zoom: 1, view: { r: [0, 0, 0, 1], d: 0 } };
  const wild = Array.from({ length: 1990 }, (_, i) => ({
    x: Math.sin(i * 1.7) * 900, y: Math.cos(i * 2.3) * 900, z: Math.sin(i * 0.9) * 900, p: 0.5,
  }));
  const packed = packStroke(meta, wild, 'cube');
  assert.equal(packed.face, 'cube-space');
  assert.ok(fromBase64(packed.pts).length + fromBase64(packed.view.z).length <= 7900, 'a wild stroke still fits');
  assert.ok(cleanView(packed.view));
  const pts = decodePoints(fromBase64(packed.pts), packed.ox, packed.oy, packed.q);
  assert.equal(readDepths(packed.view, packed.q, pts.length).length, pts.length);
  assert.equal(packStroke(meta, flat, 'flat').view.z, undefined, 'a stroke without depth carries no depths');

  // Camera 5 units in front of the origin, looking at it: 360 canvas units are one unit.
  const eye = {
    M: [1, 0, 0, 0, 1, 0, 0, 0, 1], pos: [0, 0, -5], near: 0.01, camDist: 5, fLen: 500, halfW: 400, halfH: 300, vw: 800, vh: 600,
  };
  const mark = (id, y, z) => {
    const line = [{ x: -360, y, z, p: 0.5 }, { x: 360, y, z, p: 0.5 }];
    return makeSpaceMark({ ...packStroke(meta, line, 'cube'), id }, line, z ? [z, z] : null);
  };
  const marks = [mark(1, 0, 0), mark(2, 0, 720), mark(3, 360, 0)];
  assert.deepEqual(marksAt(marks, 400, 300, eye, 10).map((h) => h.mark.id), [1, 2], 'nearest of two overlapping marks first');
  assert.deepEqual(marksAt(marks, 400, 400, eye, 10).map((h) => h.mark.id), [3]);
  assert.deepEqual(marksAt(marks, 700, 300, eye, 10), []);
});
