import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { addStroke, undoStroke } from '../src/strokes.js';
import { canvasFileName } from '../src/canvas-file.js';
import { CURRENT_SAFETY_VERSION } from '../src/safety.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

const line = (x, y, extra = {}) => {
  const q = 0.125;
  const o = [{ x, y, p: 0.6 }, { x: x + 80, y: y + 30, p: 0.7 }, { x: x + 90, y: y + 90, p: 0.5 }];
  return { brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 7, ox: x, oy: y, q, pts: toBase64(encodePoints(o, x, y, q)), ...extra };
};
const VIEW = { r: [0, 0, 0, 1], d: 0 };

async function site(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-file-'));
  const open = () => createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
  let app = open();
  let base = `http://127.0.0.1:${(await app.listen(0, '127.0.0.1')).port}`;
  const login = await fetch(`${base}/master/login`, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'pw' }),
  });
  assert.equal(login.status, 200, await login.text());
  const Cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const send = (file, headers = { Cookie }) => fetch(`${base}/master/api/canvases/import`, {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/gzip', ...headers }, body: file,
  });
  const draw = (canvasId, who, payload) => {
    const r = addStroke(app.dbCtx, {
      canvasId, sessionId: `session-of-${who}`, ipKey: `network-of-${who}`, painterKey: `painter-key-${who}`, authorName: `Name of ${who}`,
      isMaster: true, payload, nowMs: Date.now(), config: app.config,
    });
    assert.equal(r.ok, true, r.error);
    return r.stroke.id;
  };
  try {
    await fn({ app: () => app, base, Cookie, send, draw, get: (u, headers = { Cookie }) => fetch(base + u, { headers }) });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const count = (app, table) => app.dbCtx.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const TABLES = ['canvases', 'strokes', 'strokes_rt', 'strokes_space', 'strokes_space_rt', 'strokes_dive', 'people', 'spaces', 'space_members', 'strokes_guest'];
const linesOf = (file) => gunzipSync(file).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
const pack = (lines) => gzipSync(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));

async function filled({ app, draw }) {
  const { canvas } = startCanvas(app().dbCtx, { title: 'Ünder / "the" Sea' }, Date.now(), app().config);
  const ids = {
    flat: draw(canvas.id, 'ann', line(0, 0)),
    safe: draw(canvas.id, 'bob', line(500, 0)),
    hidden: draw(canvas.id, 'bob', line(900, 0)),
    gone: draw(canvas.id, 'ann', line(1500, 0)),
    dive: draw(canvas.id, 'ann', line(0, 700, { dive: 12 })),
    face: draw(canvas.id, 'cid', line(0, 0, { face: 'cube-2' })),
    space: draw(canvas.id, 'ann', line(0, 0, { face: 'flat-space', view: VIEW })),
  };
  const { stmts } = app().dbCtx;
  assert.equal(undoStroke(app().dbCtx, {
    strokeId: ids.gone, sessionId: 'session-of-ann', isMaster: true, nowMs: Date.now(), limits: app().config.limits,
  }).ok, true);
  stmts.updateStrokeFlag.run('hate', 'slur', 0.91, ids.safe);
  stmts.setStrokeFlagOverride.run('safe', ids.safe, canvas.id);
  stmts.markStrokeNsfw.run(ids.hidden, canvas.id);
  const report = Number(stmts.insertReport.run(canvas.id, canvas.id, 9).lastInsertRowid);
  stmts.addReportMark.run(ids.flat, report);
  stmts.addReporter.run(report, 'key-of-the-reporter', 'gore', 'a note with a name', 9);
  return { canvas, ids };
}

test('a canvas goes out as one file and comes back as a closed canvas of its own', async () => {
  await site(async (s) => {
    const { canvas, ids } = await filled(s);
    const res = await s.get(`/master/api/canvases/${canvas.id}/export`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), null);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="canvas-1-nder-the-sea\.canvas\.gz"$/);
    const file = Buffer.from(await res.arrayBuffer());
    const lines = linesOf(file);
    assert.equal(lines[0].safetyVersion, CURRENT_SAFETY_VERSION);
    assert.deepEqual(lines.at(-1), { end: 6 });
    assert.deepEqual(lines.find((l) => l.report), { report: { state: 'pending', reasons: ['gore'], strokes: [ids.flat] } });
    assert.ok(!lines.some((l) => l.id === ids.gone), 'erased strokes stay out');
    assert.doesNotMatch(gunzipSync(file).toString(), /session-of|network-of|painter-key|Name of|key-of|a note/);

    const answer = await s.send(file);
    const { canvas: copy, checking } = await answer.json();
    assert.equal(answer.status, 201);
    assert.equal(checking, false);
    assert.equal(copy.title, 'Ünder / "the" Sea (imported)');
    assert.equal(copy.state, 'closed');
    assert.equal(copy.strokeCount, 6);
    assert.equal(copy.bytes, s.app().dbCtx.stmts.getCanvasById.get(canvas.id).total_bytes);
    const { canvas: live } = await (await s.get('/api/state')).json();
    assert.deepEqual([live.id, live.state], [canvas.id, 'open'], 'the live canvas stays');
    const listed = await (await s.get('/api/canvases')).json();
    assert.ok(JSON.stringify(listed).includes('(imported)'), 'it is in the Gallery');

    // Exported again it is the same, except for the numbers of the strokes and the title
    const again = linesOf(Buffer.from(await (await s.get(`/master/api/canvases/${copy.id}/export`)).arrayBuffer()));
    const plain = (list) => list.filter((l) => !l.report && !l.format).map(({ id, ...rest }) => rest);
    assert.deepEqual(plain(again), plain(lines));
    const tile = await (await s.get(`/api/canvases/${copy.id}/tiles/0/0/0`)).text();
    assert.ok(tile.length > 0);
    assert.equal(s.app().dbCtx.stmts.getMeta.get('unfinished_import'), undefined);
  });
});

test('a damaged file leaves nothing behind', async () => {
  await site(async (s) => {
    const { canvas } = await filled(s);
    const file = Buffer.from(await (await s.get(`/master/api/canvases/${canvas.id}/export`)).arrayBuffer());
    const good = linesOf(file);
    const before = TABLES.map((t) => count(s.app(), t));
    const change = (fn) => { const l = structuredClone(good); fn(l); return pack(l); };
    const broken = {
      'not packed': Buffer.from('hello'),
      empty: Buffer.alloc(0),
      'cut off': file.subarray(0, file.length - 40),
      'without its end': change((l) => l.pop()),
      'a stroke missing': change((l) => l.splice(2, 1)),
      'something else': pack([{ hello: 1 }]),
      'a newer version': change((l) => { l[0].version = 2; }),
      'no sheet': change((l) => l.splice(1, 1)),
      'an unknown sheet': change((l) => { l.find((o) => o.sheet === 'cube-2').sheet = 'cube-77'; }),
      'the same sheet twice': change((l) => { l.find((o) => o.sheet === 'cube-2').sheet = null; }),
      'a bad brush': change((l) => { l[5].brush = '__proto__'; }),
      'a bad flag': change((l) => { l[3].flag = '<b>'; }),
      'a bad reason': change((l) => { l[3].reason = '<img src=x>'; }),
      'a bad artist': change((l) => { l[3].a = 'ann'; }),
      'a bad view': change((l) => { l.find((o) => o.view).view = { m: 1 }; }),
      'null': pack([good[0], null]),
    };
    for (const [name, bytes] of Object.entries(broken)) {
      const res = await s.send(bytes);
      const { error } = await res.json();
      assert.equal(res.status, 400, name);
      assert.ok(error.length > 10, name);
      assert.deepEqual(TABLES.map((t) => count(s.app(), t)), before, name);
    }
    assert.equal((await s.send(file)).status, 201, 'the next import works');
  });
});

test('only the master can export and import, and only from the site itself', async () => {
  await site(async (s) => {
    const { canvas } = await filled(s);
    assert.equal((await s.get(`/master/api/canvases/${canvas.id}/export`, {})).status, 404);
    assert.equal((await s.send(gzipSync('x'), {})).status, 404);
    assert.equal((await s.send(gzipSync('x'), { Cookie: s.Cookie, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await s.get('/master/api/canvases/999/export')).status, 404);
    const face = s.app().dbCtx.stmts.getChildSheet.get(canvas.id, 'cube-2');
    assert.equal((await s.get(`/master/api/canvases/${face.id}/export`)).status, 404, 'a face is no canvas');
  });
});

test('drawings judged by other rules are checked again, decisions of moderators stay', async () => {
  await site(async (s) => {
    const { canvas } = await filled(s);
    const lines = linesOf(Buffer.from(await (await s.get(`/master/api/canvases/${canvas.id}/export`)).arrayBuffer()));
    lines[0].safetyVersion = '1';
    Object.assign(lines.find((l) => l.dive), { flag: 'nsfw', reason: 'old', score: 0.7 });
    const { canvas: copy, checking } = await (await s.send(pack(lines))).json();
    assert.equal(checking, true);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    const rows = s.app().dbCtx.db.prepare('SELECT flag, flag_override AS o FROM strokes WHERE canvas_id = ? ORDER BY id').all(copy.id);
    assert.deepEqual(rows.map((r) => [r.flag, r.o]), [[null, null], [null, 'safe'], ['nsfw', 'nsfw'], [null, null]]);
  });
});

test('an import that a restart interrupted is taken out at the next start', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-file-'));
  const open = () => createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
  try {
    let app = open();
    const { db, stmts } = app.dbCtx;
    const { canvas } = startCanvas(app.dbCtx, { title: 'Live' }, Date.now(), app.config);
    const draw = (canvasId) => addStroke(app.dbCtx, {
      canvasId, sessionId: 'a', ipKey: 'b', isMaster: true, payload: line(0, 0), nowMs: Date.now(), config: app.config,
    });
    draw(canvas.id);
    const half = Number(db.prepare(`INSERT INTO canvases (title, state, started_at, close_reason, max_bytes)
      VALUES ('Half', 'closed', 1, 'master', 1)`).run().lastInsertRowid);
    db.prepare('UPDATE strokes SET canvas_id = ?').run(half);
    draw(canvas.id);
    stmts.setMeta.run('unfinished_import', String(half));
    assert.ok(!stmts.listClosedCanvases.all().some((c) => c.id === half), 'not in the Gallery');
    await app.close();
    app = open();
    assert.deepEqual(app.dbCtx.stmts.listAllCanvasRows.all().map((c) => c.title), ['Live']);
    assert.equal(count(app, 'strokes'), 1);
    assert.equal(app.dbCtx.stmts.getMeta.get('unfinished_import'), undefined);
    await app.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file names are plain', () => {
  assert.equal(canvasFileName({ id: 4, title: '../../"x"\r\nSet-Cookie: a' }), 'canvas-4-x-set-cookie-a.canvas.gz');
  assert.equal(canvasFileName({ id: 4, title: '絵' }), 'canvas-4.canvas.gz');
});

test('a 3D mark far out that belongs to 0, 0 still belongs there after an import', async () => {
  await site(async (s) => {
    const { canvas } = startCanvas(s.app().dbCtx, { title: 'Far' }, Date.now(), s.app().config);
    s.draw(canvas.id, 'ann', line(3000, 0, { face: 'cube-space', view: { ...VIEW, a: [0, 0] } }));
    const file = Buffer.from(await (await s.get(`/master/api/canvases/${canvas.id}/export`)).arrayBuffer());
    assert.equal((await s.send(file)).status, 201);
    const rows = s.app().dbCtx.db.prepare('SELECT ax, ay FROM strokes_space').all().map((r) => [r.ax, r.ay]);
    assert.deepEqual(rows, [[0, 0], [0, 0]]);
  });
});
