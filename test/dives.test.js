import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { openDb } from '../src/db.js';
import { findOldDives } from '../src/dives.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { parseFaceKey, sheetKey } from '../public/shared/solids.js';

function slice(x, z, extra = {}) {
  const q = 1 / (8 * 2 ** z);
  const pts = [{ x, y: 0, p: 0.5 }, { x: x + 20 / 2 ** z, y: 0, p: 0.5 }];
  return { brush: 'pen', color: '#112233', opacity: 1, width: 6 / 2 ** z, seed: 1, ox: x, oy: 0, q, pts: toBase64(encodePoints(pts, x, 0, q)), ...extra };
}

test('each shape has its own front canvas, and Z-Axis strokes are found again per shape', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-dives-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  try {
    const cid = Number(app.dbCtx.db.prepare(`INSERT INTO canvases (title, state, started_at, max_bytes) VALUES ('T', 'open', ?, 1000000)`).run(Date.now()).lastInsertRowid);
    let ip = 0;
    let cookie = '';
    const post = async (body) => {
      const res = await fetch(`${base}/api/canvases/${cid}/strokes`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
      });
      if (!cookie) cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
      if (++ip % 3 === 0) await new Promise((resolve) => { setTimeout(resolve, 800); });
      return { status: res.status, json: await res.json() };
    };
    const sheets = new Set();
    for (const face of [undefined, 'cube-front', 'octahedron-front']) {
      const r = await post(slice(0, 0, face ? { face } : {}));
      assert.equal(r.status, 201);
      sheets.add(r.json.canvasId);
    }
    assert.equal(sheets.size, 3, 'no two shapes share a front');
    assert.equal(sheetKey('cube', 0), 'cube-front');
    assert.equal(sheetKey('cube', 2), 'cube-2');
    assert.equal(sheetKey('flat', 0), null);
    assert.deepEqual(parseFaceKey('cube-front'), { solid: 'cube', face: 0, key: 'cube-front' });
    assert.equal(parseFaceKey('flat-front'), null);

    const a = await post(slice(0, 1, { face: 'cube-front', dive: 77 }));
    const b = await post(slice(20, 1.5, { face: 'cube-3', dive: 78 }));
    assert.equal(a.json.stroke.dive, 77);
    for (const dive of [0, -1, 1.5, 2 ** 31, '5', [5], {}]) assert.equal((await post(slice(0, 1, { dive }))).status, 400, JSON.stringify(dive));

    const get = async (solid) => (await fetch(`${base}/api/canvases/${cid}/dives?solid=${solid}`)).json();
    const cube = await get('cube');
    assert.deepEqual(cube.strokes.map((s) => [s.id, s.face, s.dive]), [[a.json.stroke.id, 0, 77], [b.json.stroke.id, 3, 78]]);
    assert.equal('session_id' in cube.strokes[0], false);
    assert.deepEqual((await get('flat')).strokes, []);
    assert.equal((await fetch(`${base}/api/canvases/${cid}/dives?solid=__proto__`)).status, 404);

    // Slices from before they were marked are joined once at start-up
    const { db, stmts } = app.dbCtx;
    db.exec('DELETE FROM strokes_dive; DELETE FROM app_meta WHERE key = \'dives_found\'');
    const root = stmts.getCanvasById.get(cid);
    const add = (x, z, at) => {
      const s = slice(x, z);
      const id = Number(stmts.insertStroke.run(root.id, 'old', 'ip', s.brush, s.color, 1, s.width, 1, x, 0, s.q, Buffer.from(s.pts, 'base64'), 20, 10, 1, at).lastInsertRowid);
      return id;
    };
    const chain = [add(0, 0, 1000), add(20, 0.3, 1100), add(20 + 20 / 2 ** 0.3, 0.6, 1200)];
    add(500, 0.9, 1300); // far away: a new drawing, not the next slice
    assert.equal(findOldDives(app.dbCtx), 2);
    assert.equal(findOldDives(app.dbCtx), 0);
    assert.deepEqual((await get('flat')).strokes.map((s) => [s.id, s.dive]), chain.map((id) => [id, chain[0]]));
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('slices that are marked already do not stop the search for old ones, or the server', () => {
  const dbCtx = openDb(':memory:');
  const { stmts } = dbCtx;
  stmts.insertCanvas.run('Old', 1000, null, 50_000_000);
  const pts = Buffer.from(encodePoints([{ x: 0, y: 0, p: 1 }, { x: 1, y: 0, p: 1 }], 0, 0, 0.125));
  const ids = [0.125, 0.1, 0.08].map((q, i) => Number(stmts.insertStroke
    .run(1, 'old', 'ip', 'pen', '#112233', 1, 4, 1, 0, 0, q, pts, 20, 10, 1, 2000 + i).lastInsertRowid));
  stmts.insertDive.run(ids[0], 1, ids[0]);
  stmts.insertDive.run(ids[1], 1, ids[0]);
  findOldDives(dbCtx);
  assert.equal(dbCtx.db.prepare('SELECT COUNT(*) AS n FROM strokes_dive').get().n, 3);
  dbCtx.close();
});
