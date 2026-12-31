import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

// A tiny browser: keeps its own cookies.
function visitor(base) {
  const jar = new Map();
  const call = async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        Origin: base,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, ...v] = c.split(';')[0].split('=');
      jar.set(k, v.join('='));
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* page */ }
    return { status: res.status, json, text };
  };
  return {
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    // Collects live events until the returned function is called.
    async listen(url) {
      const ctl = new AbortController();
      const res = await fetch(base + url, { signal: ctl.signal, headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
      const names = [];
      (async () => {
        let buf = '';
        for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
          buf += chunk;
          let at;
          while ((at = buf.indexOf('\n\n')) >= 0) {
            const name = /event: (.+)/.exec(buf.slice(0, at));
            if (name) names.push(name[1]);
            buf = buf.slice(at + 2);
          }
        }
      })().catch(() => {});
      return { names, stop: () => ctl.abort() };
    },
  };
}

const poly = (pts) => {
  const q = 0.125;
  const o = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
  return {
    brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1, ox: o[0].x, oy: o[0].y, q,
    pts: toBase64(encodePoints(o, o[0].x, o[0].y, q)),
  };
};
const RUDE_WORD = [
  [[100, 100], [100, 170]], [[100, 100], [136, 100]], [[100, 134], [128, 134]],
  [[150, 100], [150, 152], [160, 170], [178, 170], [188, 152], [188, 100]],
  [[238, 108], [218, 100], [202, 118], [200, 135], [202, 154], [218, 170], [238, 162]],
  [[252, 100], [252, 170]], [[288, 100], [253, 136], [288, 170]],
];
const HOUSE = [
  [[600, 700], [600, 600], [700, 600], [700, 700], [600, 700]],
  [[590, 600], [650, 540], [710, 600]],
  [[640, 700], [640, 660], [665, 660], [665, 700]],
];

async function withSite(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-reviews-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
  startCanvas(app.dbCtx, { title: 'Reviews', closesAt: null }, Date.now(), app.config);
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const cid = app.dbCtx.stmts.getOpenCanvas.get().id;
  const draw = async (who, lines) => {
    const ids = [];
    for (const l of lines) {
      const r = await who.post(`/api/canvases/${cid}/strokes`, poly(l));
      assert.equal(r.status, 201);
      ids.push(r.json.stroke.id);
    }
    return ids;
  };
  try {
    const master = visitor(base);
    assert.equal((await master.post('/master/login', { password: 'pw' })).status, 200);
    const invite = await master.post('/master/api/moderators/invite', { label: 'm' });
    const mod = visitor(base);
    assert.equal((await mod.post(invite.json.invitePath, { username: 'mia', password: 'modpassword1', confirm: 'modpassword1' })).status, 201);
    const flagOf = async (id) => {
      const t = await visitor(base).get(`/api/canvases/${cid}/tiles/0/${id.tx}/${id.ty}`);
      return t.json.strokes.find((s) => s.id === id.id)?.f || 0;
    };
    await fn({ app, base, cid, draw, master, mod, flagOf, person: () => visitor(base) });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('an artist sees only their own hidden drawing, asks for a review, and any moderator can show it again', async () => {
  await withSite(async ({ cid, draw, mod, flagOf, person }) => {
    const ann = person();
    const bob = person();
    await ann.get('/api/state');
    await bob.get('/api/state');
    const live = await ann.listen(`/api/events?canvas=${cid}`);
    const bobLive = await bob.listen(`/api/events?canvas=${cid}`);
    const ids = await draw(ann, RUDE_WORD);

    const mine = await ann.get(`/api/canvases/${cid}/my-hidden`);
    assert.equal(mine.json.drawings.length, 1);
    assert.deepEqual(mine.json.drawings[0].strokeIds, ids);
    assert.equal(mine.json.drawings[0].state, 'hidden');
    assert.doesNotMatch(mine.text, /session|ip_key|painter|reason|\/mod|master/);
    assert.equal((await bob.get(`/api/canvases/${cid}/my-hidden`)).json.drawings.length, 0);

    // Nobody can ask for somebody else's drawing, and asking twice changes nothing.
    assert.equal((await bob.post(`/api/canvases/${cid}/my-hidden/review`, { ids })).status, 403);
    assert.equal((await ann.post(`/api/canvases/${cid}/my-hidden/review`, { ids })).json.requested, true);
    assert.equal((await ann.post(`/api/canvases/${cid}/my-hidden/review`, { ids })).json.requested, false);
    assert.equal((await ann.get(`/api/canvases/${cid}/my-hidden`)).json.drawings[0].state, 'pending');

    // Moderators only.
    assert.equal((await bob.get(`/mod/api/canvases/${cid}/reviews`)).status, 404);
    const list = await mod.get(`/mod/api/canvases/${cid}/reviews`);
    assert.equal(list.json.reviews.length, 1);
    assert.deepEqual(list.json.reviews[0].strokeIds, ids);
    assert.ok(list.json.reviews[0].preview.length > 0);
    const { reviewId } = list.json.reviews[0];
    assert.equal((await mod.post(`/mod/api/reviews/${reviewId}`, { decision: 'maybe' })).status, 400);
    assert.equal((await mod.post(`/mod/api/reviews/${reviewId}`, { decision: 'approve' })).json.state, 'approved');
    assert.equal((await mod.post(`/mod/api/reviews/${reviewId}`, { decision: 'deny' })).status, 409, 'one answer per request');

    assert.equal(await flagOf({ id: ids[0], tx: 0, ty: 0 }), 0, 'the drawing is visible again');
    const after = await ann.get(`/api/canvases/${cid}/my-hidden`);
    assert.equal(after.json.drawings.length, 0);
    assert.deepEqual(after.json.answers.map((a) => a.state), ['approved']);
    await ann.post(`/api/canvases/${cid}/my-hidden/seen`);
    assert.equal((await ann.get(`/api/canvases/${cid}/my-hidden`)).json.answers.length, 0);

    await new Promise((r) => { setTimeout(r, 60); });
    assert.ok(live.names.includes('my-flags'), 'the artist is told live');
    assert.ok(bobLive.names.includes('flags') && !bobLive.names.includes('my-flags'), 'other people are not');
    live.stop();
    bobLive.stop();
  });
});

test('a denied review keeps the drawing hidden for good, and the master can answer too', async () => {
  await withSite(async ({ cid, draw, master, flagOf, person }) => {
    const ann = person();
    const ids = await draw(ann, RUDE_WORD);
    await ann.post(`/api/canvases/${cid}/my-hidden/review`, { ids });
    const { reviews } = (await master.get(`/master/api/canvases/${cid}/reviews`)).json;
    assert.equal((await master.post(`/master/api/reviews/${reviews[0].reviewId}`, { decision: 'deny' })).json.state, 'denied');
    const mine = (await ann.get(`/api/canvases/${cid}/my-hidden`)).json;
    assert.equal(mine.drawings[0].state, 'denied');
    assert.deepEqual(mine.answers.map((a) => a.state), ['denied']);
    assert.equal((await ann.post(`/api/canvases/${cid}/my-hidden/review`, { ids })).json.requested, false, 'the answer is final');
    // Taking one letter away would normally clear the rest; a moderator's decision stays.
    await master.post('/master/api/strokes/remove', { ids: [ids[6]] });
    assert.equal(await flagOf({ id: ids[0], tx: 0, ty: 0 }), 1);
  });
});

test('a moderator marks a whole drawing not safe for work, it stays hidden, and the artist can ask', async () => {
  await withSite(async ({ cid, draw, mod, master, flagOf, person }) => {
    const ann = person();
    const ids = await draw(ann, HOUSE);
    const other = await draw(person(), [[[640, 640], [690, 690]]]);
    assert.equal((await person().get(`/mod/api/strokes/${ids[0]}/drawing`)).status, 404);
    const whole = await mod.get(`/mod/api/strokes/${ids[1]}/drawing`);
    assert.deepEqual(whole.json.ids, ids, 'the whole drawing, without the marks of others');

    assert.equal((await person().post('/mod/api/strokes/mark-nsfw', { canvasId: cid, ids })).status, 404);
    const res = await mod.post('/mod/api/strokes/mark-nsfw', { canvasId: cid, ids });
    assert.deepEqual(res.json.ids, ids);
    assert.equal(await flagOf({ id: ids[0], tx: 1, ty: 1 }), 1);
    assert.equal(await flagOf({ id: other[0], tx: 1, ty: 1 }), 0);

    // New marks next to it and removals nearby start a new check; the decision must survive both.
    const more = await draw(ann, [[[720, 700], [740, 660]]]);
    await master.post('/master/api/strokes/remove', { ids: more });
    assert.equal(await flagOf({ id: ids[0], tx: 1, ty: 1 }), 1);
    assert.equal((await mod.get(`/mod/api/canvases/${cid}/flagged`)).json.items[0].reason, 'moderator');
    assert.equal((await ann.get(`/api/canvases/${cid}/my-hidden`)).json.drawings.length, 1);

    // Marking it safe again undoes it.
    await mod.post('/mod/api/strokes/mark-safe', { canvasId: cid, ids });
    assert.equal(await flagOf({ id: ids[0], tx: 1, ty: 1 }), 0);
  });
});

test('after a rule change a big site starts at once and checks its strokes in the background', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-scan-'));
  try {
    const first = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
    startCanvas(first.dbCtx, { title: 'Scan', closesAt: null }, Date.now(), first.config);
    const { port } = await first.listen(0, '127.0.0.1');
    const cid = first.dbCtx.stmts.getOpenCanvas.get().id;
    const ann = visitor(`http://127.0.0.1:${port}`);
    const ids = [];
    for (const l of RUDE_WORD) ids.push((await ann.post(`/api/canvases/${cid}/strokes`, poly(l))).json.stroke.id);
    const plain = (await ann.post(`/api/canvases/${cid}/strokes`, poly([[900, 900], [980, 940]]))).json.stroke.id;
    await first.close();

    const db = new DatabaseSync(path.join(dir, 'canvas.db'));
    db.exec(`UPDATE strokes SET flag = NULL; DELETE FROM app_meta WHERE key = 'safety_version'; UPDATE canvases SET stroke_count = 5000`);
    db.prepare(`UPDATE strokes SET flag = 'nsfw', flag_reason = 'shape' WHERE id = ?`).run(plain);
    db.close();

    const second = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
    const flags = () => second.dbCtx.db.prepare('SELECT id FROM strokes WHERE flag IS NOT NULL ORDER BY id').all().map((r) => r.id);
    assert.deepEqual(flags(), [plain], 'startup does not wait for the check');
    assert.equal(await second.safetyScan.done, true);
    assert.deepEqual(flags(), ids, 'the word is found and the old mistake is cleared');
    await second.close();

    const third = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
    assert.equal(await third.safetyScan.done, false, 'only once per rule change');
    await third.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a scan never undoes what was found or cleared while it was running', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-scan-race-'));
  try {
    const first = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
    startCanvas(first.dbCtx, { title: 'Race', closesAt: null }, Date.now(), first.config);
    const { port } = await first.listen(0, '127.0.0.1');
    const cid = first.dbCtx.stmts.getOpenCanvas.get().id;
    const base = `http://127.0.0.1:${port}`;
    const ann = visitor(base);
    const ids = [];
    for (const l of RUDE_WORD) ids.push((await ann.post(`/api/canvases/${cid}/strokes`, poly(l))).json.stroke.id);
    const plain = [];
    for (const x of [900, 1900]) plain.push((await ann.post(`/api/canvases/${cid}/strokes`, poly([[x, 900], [x + 80, 940]]))).json.stroke.id);
    first.dbCtx.db.exec(`UPDATE strokes SET flag = NULL, flag_reason = NULL; UPDATE strokes SET flag = 'nsfw', flag_reason = 'shape' WHERE id IN (${plain}); DELETE FROM app_meta WHERE key = 'safety_version'; UPDATE canvases SET stroke_count = 5000`);
    await first.close();

    const second = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir });
    const { db, stmts } = second.dbCtx;
    const flagged = () => db.prepare('SELECT id FROM strokes WHERE flag IS NOT NULL ORDER BY id').all().map((r) => r.id);
    const before = Date.now();
    const rows = ids.map((id) => stmts.getStrokeWithBbox.get(id));
    second.safety.evaluateNeighborhood(cid, [rows.at(-1)], { allowClear: false, strokeId: ids.at(-1) });
    assert.deepEqual(flagged(), [...ids, ...plain], 'the word is found at once');
    const { judgedSince } = second.safety;
    assert.equal(judgedSince(ids[0], before), true, 'remembered while the scan runs');
    assert.equal(judgedSince(ids[0], Date.now() + 1000), false, 'but a sheet read later knows as much');
    assert.equal(judgedSince(plain[0], 0), false);
    // As if the first plain stroke became part of something bad right after its sheet was read
    second.safety.judgedSince = (id) => id === plain[0];
    assert.equal(await second.safetyScan.done, true);
    assert.deepEqual(flagged(), [...ids, plain[0]], 'what was judged in between is left alone, the rest is cleared');
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(judgedSince(ids[0], 0), false, 'nothing is kept after the scan');
    await second.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
