import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server.js';
import { closeCanvas, startCanvas } from '../src/canvases.js';
import { cleanReport } from '../src/drawing-reports.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

function visitor(base) {
  const jar = new Map();
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        Origin: base,
        Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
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
    jar,
    call,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    report: (strokeId, reason = 'nudity', note) => call('POST', '/api/reports', { strokeId, reason, note }),
  };
}

const line = (pts, extra = {}) => {
  const q = 0.125;
  const o = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
  return {
    brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1, ox: o[0].x, oy: o[0].y, q,
    pts: toBase64(encodePoints(o, o[0].x, o[0].y, q)), ...extra,
  };
};
const HOUSE = [
  [[600, 700], [600, 600], [700, 600], [700, 700], [600, 700]],
  [[590, 600], [650, 540], [710, 600]],
  [[640, 700], [640, 660], [665, 660], [665, 700]],
];

async function withSite(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-reports-'));
  const clock = { now: Date.now() };
  const app = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir, now: () => clock.now });
  startCanvas(app.dbCtx, { title: 'Reports', closesAt: null }, clock.now, app.config);
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const cid = app.dbCtx.stmts.getOpenCanvas.get().id;
  const draw = async (who, lines, extra) => {
    const ids = [];
    for (const l of lines) {
      clock.now += 1000;
      const r = await who.post(`/api/canvases/${cid}/strokes`, line(l, extra));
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
    const list = async (canvas = cid) => (await mod.get(`/mod/api/canvases/${canvas}/reports`)).json.reports;
    const flagsOf = (ids) => ids.map((id) => app.dbCtx.stmts.getStrokeById.get(id)).map((r) => Boolean(r.flag && r.flag_override !== 'safe'));
    await fn({ app, base, cid, clock, draw, master, mod, list, flagsOf, person: () => visitor(base), db: app.dbCtx.db });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('anybody can report a drawing without an account; it stays visible and only moderators read the report', async () => {
  await withSite(async ({ cid, draw, mod, master, list, flagsOf, person, db }) => {
    const ids = await draw(person(), HOUSE);
    const bob = person(); // not even a cookie yet
    const frame = await bob.get(`/api/strokes/${ids[1]}/outline`);
    assert.equal(frame.status, 200);
    assert.equal(frame.json.canvasId, cid);
    assert.ok(frame.json.bbox.minx <= 590 && frame.json.bbox.maxx >= 710 && frame.json.bbox.maxy >= 700, 'the whole drawing is framed');
    assert.deepEqual(Object.keys(frame.json).sort(), ['bbox', 'canvasId', 'face', 'sizes', 'solid', 'x', 'y', 'z'], 'and nothing else is said about it');
    for (const s of frame.json.sizes) assert.deepEqual(Object.keys(s).sort(), ['bbox', 'face', 'size', 'solid', 'x', 'y', 'z'], 'nor about its parts');

    const sent = await bob.report(ids[1], 'gore', '  look\nhere <b>\u202e  ');
    assert.equal(sent.status, 201);
    assert.deepEqual(sent.json, { ok: true });
    assert.deepEqual(flagsOf(ids), [false, false, false], 'a report hides nothing');

    const [rp, ...rest] = await list();
    assert.equal(rest.length, 0);
    assert.deepEqual(rp.strokeIds, ids, 'the server finds the whole drawing itself');
    assert.equal(rp.people, 1);
    assert.deepEqual(rp.reasons, [{ reason: 'gore', count: 1 }]);
    assert.deepEqual(rp.notes, ['look here <b>'], 'one line of plain text');
    assert.equal(rp.hidden, 'none');
    assert.match(rp.linkQuery, /^\?x=/);

    // Who reported stays unknown: not in the answer, and in the database only as a keyed hash
    const text = (await master.get(`/master/api/canvases/${cid}/reports`)).text;
    assert.doesNotMatch(text, /person|painter|session|ip_key/);
    const kept = db.prepare('SELECT * FROM drawing_report_people').all();
    assert.equal(kept.length, 1);
    assert.match(kept[0].person, /^[0-9a-f]{32}$/);
    assert.equal(db.prepare('SELECT 1 FROM people WHERE name = ?').get(kept[0].person), undefined, 'it matches no artist');
    for (const v of bob.jar.values()) assert.ok(!v.includes(kept[0].person));

    // Visitors can neither read nor answer reports
    assert.equal((await bob.get(`/mod/api/canvases/${cid}/reports`)).status, 404);
    assert.equal((await bob.get(`/master/api/canvases/${cid}/reports`)).status, 404);
    assert.equal((await bob.post(`/mod/api/reports/${rp.reportId}`, { decision: 'hide' })).status, 404);
    assert.equal((await bob.get('/api/reports')).status, 404);
    assert.equal((await mod.call('POST', `/mod/api/reports/${rp.reportId}`, { decision: 'hide' }, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await list()).length, 1);
  });
});

test('the same person counts once, and reports of one drawing collapse into one with a count', async () => {
  await withSite(async ({ draw, list, person, clock }) => {
    const ann = person();
    const ids = await draw(ann, HOUSE);
    const far = await draw(ann, [[[3000, 3000], [3080, 3060]]]);
    const beside = await draw(person(), [[[640, 640], [690, 690]]]);
    const [bob, cat] = [person(), person()];
    await bob.report(ids[0], 'hate');
    assert.deepEqual((await bob.report(ids[2], 'gore', 'again')).json, { ok: true }, 'the second time is answered just as friendly');
    clock.now += 1000;
    await cat.report(ids[1], 'gore', 'yuck');
    await cat.report(far[0], 'other');
    await cat.report(beside[0], 'other');
    const reports = await list();
    assert.deepEqual(reports.map((r) => r.strokeIds), [ids, far, beside], "another artist's mark on top is a drawing of its own");
    assert.equal(reports[0].people, 2);
    assert.deepEqual(reports[0].reasons, [{ reason: 'hate', count: 1 }, { reason: 'gore', count: 1 }]);
    assert.deepEqual(reports[0].notes, ['yuck']);

    // A new line joins the two drawings of the artist: two reports become one, nobody is counted twice
    await draw(ann, [[[700, 700], [3000, 3000]]]);
    await bob.report(far[0], 'hate');
    const joined = await list();
    assert.equal(joined.length, 2);
    assert.equal(joined[0].people, 2);
    assert.equal(joined[0].strokeIds.length, ids.length + far.length + 1);
  });
});

test('dismissed drawings stay dismissed until a mark is added that no moderator has seen', async () => {
  await withSite(async ({ cid, draw, mod, list, flagsOf, person, db }) => {
    const ann = person();
    const ids = await draw(ann, HOUSE);
    await person().report(ids[0], 'other');
    const [rp] = await list();
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'maybe' })).status, 400);
    assert.equal((await mod.post('/mod/api/reports/999', { decision: 'hide' })).status, 404);
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'dismiss', marks: 3 })).json.state, 'dismissed');
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'hide' })).status, 409, 'one answer per report');
    assert.deepEqual(flagsOf(ids), [false, false, false]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drawing_report_people').get().n, 0, 'who reported is forgotten with the answer');

    assert.deepEqual((await person().report(ids[2], 'hate')).json, { ok: true });
    assert.equal((await list()).length, 0, 'the same marks do not come back');
    const more = await draw(ann, [[[720, 700], [740, 660]]]);
    await person().report(ids[2], 'hate');
    const [again] = await list();
    assert.deepEqual(again.strokeIds, [...ids, ...more]);
    assert.equal((await mod.get(`/mod/api/canvases/${cid}/flagged`)).json.totalCount, 0);
  });
});

test('"Hide" hides the drawing like Mark NSFW does and tells the open pages', async () => {
  await withSite(async ({ base, cid, app, draw, master, mod, list, flagsOf, person }) => {
    const ann = person();
    const ids = await draw(ann, HOUSE);
    await person().report(ids[0], 'nudity');
    const [rp] = await list();
    // The drawing grows while the moderator looks at it: hiding unseen marks needs a second look
    const more = await draw(ann, [[[720, 700], [740, 660]]]);
    await person().report(more[0], 'nudity');
    const grown = await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'hide', marks: rp.strokeCount });
    assert.equal(grown.status, 409);
    assert.equal(grown.json.reason, 'grown');
    assert.deepEqual(flagsOf(ids), [false, false, false]);

    const seen = [];
    const { emit } = app.events;
    app.events.emit = (sheet, name, data) => { seen.push([sheet, name, data]); emit(sheet, name, data); };
    assert.equal((await master.post(`/master/api/reports/${rp.reportId}`, { decision: 'hide', marks: 4 })).json.state, 'hidden');
    assert.deepEqual(flagsOf([...ids, ...more]), [true, true, true, true]);
    const flags = seen.find(([, name]) => name === 'flags');
    assert.equal(flags[0], cid);
    assert.deepEqual(flags[2].updates.map((u) => [u.id, u.f]), [...ids, ...more].map((id) => [id, 1]));
    const tile = await visitor(base).get(`/api/canvases/${cid}/tiles/0/1/1`);
    assert.equal(tile.json.strokes.find((s) => s.id === ids[0]).f, 1, 'visitors in Safe Mode lose it');
    assert.equal((await ann.get(`/api/canvases/${cid}/my-hidden`)).json.drawings.length, 1, 'the artist can ask for a second look');
    assert.equal((await list()).length, 0);
    await person().report(ids[0], 'nudity');
    assert.equal((await list()).length, 0, 'what a moderator has hidden needs no report');
  });
});

test('reports close themselves when the drawing is removed or hidden another way', async () => {
  await withSite(async ({ cid, draw, master, mod, list, person }) => {
    const gone = await draw(person(), HOUSE);
    const hidden = await draw(person(), [[[2000, 2000], [2080, 2060]]]);
    const half = await draw(person(), [[[4000, 4000], [4080, 4060]], [[4000, 4060], [4080, 4000]]]);
    for (const [id] of [gone, hidden, half]) await person().report(id, 'other');
    assert.equal((await list()).length, 3);
    const [first] = await list();
    await master.post('/master/api/strokes/remove', { ids: [...gone, half[0]] });
    assert.equal((await mod.post(`/mod/api/reports/${first.reportId}`, { decision: 'hide' })).status, 409);
    await mod.post('/mod/api/strokes/mark-nsfw', { canvasId: cid, ids: hidden });
    const left = await list();
    assert.deepEqual(left.map((r) => r.strokeIds), [[half[1]]], 'only what is left of it');
    assert.equal((await person().report(gone[0])).status, 404);
    assert.equal((await person().get(`/api/strokes/${gone[0]}/outline`)).status, 404);
    // A drawing that came back can be reported again
    await master.post('/master/api/strokes/restore', { ids: gone });
    assert.equal((await person().report(gone[0])).status, 201);
    assert.equal((await list()).length, 2);
  });
});

test('a deleted drawing that a moderator brings back still has its report; later it is closed for good', async () => {
  await withSite(async ({ clock, draw, master, mod, list, person, db }) => {
    const ids = await draw(person(), HOUSE);
    await person().report(ids[0], 'hate', 'look');
    const [rp] = await list();
    await master.post('/master/api/strokes/remove', { ids });
    assert.equal((await list()).length, 0);
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'dismiss' })).status, 409);
    await master.post('/master/api/strokes/restore', { ids });
    const [back] = await list();
    assert.deepEqual([back.reportId, back.people, back.notes], [rp.reportId, 1, ['look']]);

    await master.post('/master/api/strokes/remove', { ids });
    clock.now += 2 * 3600_000;
    assert.equal((await list()).length, 0);
    assert.equal(db.prepare('SELECT state FROM drawing_reports').get().state, 'gone');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drawing_report_people').get().n, 0);
  });
});

test('a mark swapped for another one while the moderator looks is not judged unseen', async () => {
  await withSite(async ({ draw, mod, list, person }) => {
    const ann = person();
    const ids = await draw(ann, HOUSE);
    await person().report(ids[0], 'other');
    const [rp] = await list();
    assert.equal((await ann.call('DELETE', `/api/strokes/${ids[2]}`)).status, 200);
    const [swapped] = await draw(ann, [[[640, 700], [640, 660]]]);
    await person().report(swapped, 'other');
    const seen = { marks: rp.strokeCount, newest: rp.strokeIds.at(-1) };
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'dismiss', ...seen })).json.reason, 'grown');
    const [now] = await list();
    assert.deepEqual(now.strokeIds, [ids[0], ids[1], swapped]);
    assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'dismiss', marks: 3, newest: swapped })).status, 200);
  });
});

test('closed canvases, the faces of a shape and marks in the air can be reported too', async () => {
  await withSite(async ({ app, cid, clock, draw, mod, list, flagsOf, person }) => {
    const ann = person();
    const face = await draw(ann, HOUSE, { face: 'cube-2' });
    const view = { r: [0, 0, 0, 1], d: 40 };
    clock.now += 5000;
    const air = await ann.post(`/api/canvases/${cid}/strokes`, line([[0, 0], [60, 40]], { face: 'cube-space', view }));
    assert.equal(air.status, 201, air.text);
    closeCanvas(app.dbCtx, cid, 'master', clock.now, app.config.limits);
    startCanvas(app.dbCtx, { title: 'Next', closesAt: null }, clock.now, app.config);

    const bob = person();
    const frame = await bob.get(`/api/strokes/${face[0]}/outline`);
    assert.deepEqual([frame.json.solid, frame.json.face], ['cube', 2]);
    assert.deepEqual((await bob.get(`/api/strokes/${air.json.stroke.id}/outline`)).json.view.r, view.r);
    assert.equal((await bob.report(face[0], 'hate')).status, 201);
    assert.equal((await bob.report(air.json.stroke.id, 'hate')).status, 201);
    const reports = await list();
    assert.deepEqual(reports.map((r) => [r.solid, r.faceIndex]), [['cube', 2], ['cube', 0]]);
    assert.match(reports[1].linkQuery, /v=/);
    for (const r of reports) assert.equal((await mod.post(`/mod/api/reports/${r.reportId}`, { decision: 'hide', marks: r.strokeCount })).status, 200);
    assert.deepEqual(flagsOf([...face, air.json.stroke.id]), [true, true, true, true]);
    assert.equal((await list(app.dbCtx.stmts.getOpenCanvas.get().id)).length, 0, 'every canvas has its own list');
    assert.equal((await mod.get('/mod/api/canvases/999/reports')).status, 404);
  });
});

test('bad reports are refused, and so are pages of other sites', async () => {
  await withSite(async ({ draw, list, person }) => {
    const [id] = await draw(person(), HOUSE);
    const bob = person();
    const good = { strokeId: id, reason: 'hate' };
    for (const bad of [
      null, [], 7, {}, { reason: 'hate' }, { ...good, strokeId: String(id) }, { ...good, strokeId: -1 }, { ...good, strokeId: 1.5 }, { ...good, strokeId: 1e300 },
      { ...good, reason: 'constructor' }, { ...good, reason: ['hate'] }, { strokeId: id }, { ...good, note: 'x'.repeat(201) }, { ...good, note: { a: 1 } },
    ]) assert.equal((await bob.call('POST', '/api/reports', bad)).status, 400, JSON.stringify(bad));
    assert.equal((await bob.call('POST', '/api/reports', good, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await bob.call('POST', '/api/reports', good, { Origin: '' })).status, 403);
    assert.equal((await bob.call('POST', '/api/reports', good, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await bob.report(id + 500)).status, 404);
    assert.equal((await list()).length, 0);
    // Ids of other marks sent along change nothing: only the tapped mark counts
    assert.equal((await bob.call('POST', '/api/reports', { ...good, ids: [id + 1], canvasId: 9, painterKey: 'x' })).status, 201);
    assert.equal((await list())[0].strokeIds.length, 3);
  });
  assert.equal(cleanReport({ strokeId: 1, reason: 'other', note: 'x'.repeat(200) }).note.length, 200);
  assert.equal(cleanReport({ strokeId: 1, reason: 'other', note: null }).note, '');
});

test('reports are limited per visitor, per network and by how many are waiting', async () => {
  await withSite(async ({ app, clock, draw, list, person }) => {
    const { REPORTS_PER_HOUR, REPORT_MAX_OPEN, IP_MULTIPLIER } = app.config.limits;
    const ids = [];
    for (let i = 0; i < REPORT_MAX_OPEN + 1; i++) {
      ids.push((await draw(person(), [[[i * 4000, 0], [i * 4000 + 50, 40]]]))[0]);
    }
    const bob = person();
    for (let i = 0; i < REPORTS_PER_HOUR; i++) assert.equal((await bob.report(ids[i])).status, 201);
    const refused = await bob.report(ids[REPORTS_PER_HOUR]);
    assert.equal(refused.status, 429);
    assert.ok(refused.json.retryAfter > 60);
    clock.now += 150_000; // a short break, long enough for the drawing limits to be forgotten, does not help much
    await person().report(ids[0]);
    assert.equal((await bob.report(ids[REPORTS_PER_HOUR])).status, 429);

    clock.now += 3600_000;
    for (let i = REPORTS_PER_HOUR; i < REPORT_MAX_OPEN; i++) assert.equal((await bob.report(ids[i])).status, 201);
    clock.now += 3600_000;
    const tooMany = await bob.report(ids[REPORT_MAX_OPEN]);
    assert.equal(tooMany.status, 429, 'too many waiting');
    assert.equal((await bob.report(ids[0])).status, 201, 'one of the waiting ones again is fine');

    // Looking a drawing up is work too: ten at once, then one per second
    const look = async (n) => { let ok = 0; for (let i = 0; i < n; i++) ok += (await bob.get(`/api/strokes/${ids[0]}/outline`)).status === 200; return ok; };
    assert.equal(await look(12), 10);
    clock.now += 1000;
    assert.equal(await look(3), 1);

    // Throwing the cookies away only helps until the network has had its share
    clock.now += 3600_000 * 3;
    let sent = 0;
    while ((await person().report(ids[1])).status === 201) sent++;
    assert.equal(sent, REPORTS_PER_HOUR * IP_MULTIPLIER);
    assert.equal((await list()).length, REPORT_MAX_OPEN);
  });
});

test('somebody whose reports are always dismissed is thanked as always, but no longer heard', async () => {
  await withSite(async ({ db, draw, mod, list, person }) => {
    const bob = person();
    const answers = [];
    const ids = [];
    for (let i = 0; i < 9; i++) ids.push((await draw(person(), [[[i * 4000, 0], [i * 4000 + 50, 40]]]))[0]);
    for (const id of ids) {
      const r = await bob.report(id, 'other');
      answers.push(JSON.stringify([r.status, r.json]));
      for (const rp of await list()) assert.equal((await mod.post(`/mod/api/reports/${rp.reportId}`, { decision: 'dismiss' })).status, 200);
    }
    assert.equal(new Set(answers).size, 1, 'nothing in the answer tells');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drawing_reports').get().n, 7, 'five, and then two a day');
    assert.equal((await person().report(ids[8], 'other')).status, 201);
    assert.equal((await list()).length, 1, 'others can still report the same drawing');
    const kept = JSON.stringify(db.prepare('SELECT * FROM report_trust').all());
    assert.ok(!kept.includes('127.0.0.1') && ![...bob.jar.values()].some((v) => kept.includes(v.split('.')[0])));
  });
});

test('a database from before the reports gets the new tables at start and keeps everything', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-old-'));
  try {
    const env = { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' };
    const first = createApp({ env, dataDir: dir });
    startCanvas(first.dbCtx, { title: 'Old', closesAt: null }, Date.now(), first.config);
    await first.close();
    const db = new DatabaseSync(path.join(dir, 'canvas.db'));
    db.exec('DROP TABLE drawing_report_people; DROP TABLE drawing_report_marks; DROP TABLE drawing_reports;');
    db.close();
    for (let i = 0; i < 2; i++) { // a second start changes nothing
      const app = createApp({ env, dataDir: dir });
      const { port } = await app.listen(0, '127.0.0.1');
      const who = visitor(`http://127.0.0.1:${port}`);
      const cid = app.dbCtx.stmts.getOpenCanvas.get().id;
      const { json } = await who.post(`/api/canvases/${cid}/strokes`, line([[i * 3000, 0], [i * 3000 + 50, 50]]));
      assert.equal((await who.report(json.stroke.id)).status, 201);
      assert.equal(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM drawing_reports').get().n, i + 1);
      await app.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
