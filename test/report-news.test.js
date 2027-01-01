// Moderators hear about reports: a number in their menu, at once on open pages, and as a notification.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { arePushKeys, isPushAddress, seal } from '../src/web-push.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

const b64 = (v) => Buffer.from(v).toString('base64url');
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });

// A browser that can get notifications
function device(name) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    sub: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } },
    open(body) {
      const own = body.subarray(21, 21 + body[20]);
      const derive = (key, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, n));
      const secret = derive(ecdh.computeSecret(own), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), own]), 32);
      const salt = body.subarray(0, 16);
      const d = crypto.createDecipheriv('aes-128-gcm', derive(secret, salt, 'Content-Encoding: aes128gcm\0', 16), derive(secret, salt, 'Content-Encoding: nonce\0', 12));
      d.setAuthTag(body.subarray(-16));
      const text = Buffer.concat([d.update(body.subarray(21 + body[20], -16)), d.final()]);
      assert.equal(text.at(-1), 2);
      return JSON.parse(text.subarray(0, -1));
    },
  };
}

async function house(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-news-'));
  const clock = { now: Date.now() };
  const sent = [];
  let status = 201;
  const app = createApp({
    env: { MASTER_PASSWORD: 'pw' }, dataDir: dir, now: () => clock.now,
    overrides: { nodeEnv: 'test' },
    fetchFn: async (url, init) => { sent.push({ url, ...init }); return new Response(null, { status }); },
  });
  startCanvas(app.dbCtx, { title: 'News', closesAt: null }, clock.now, app.config);
  const cid = app.dbCtx.stmts.getOpenCanvas.get().id;
  const base = `http://127.0.0.1:${(await app.listen(0, '127.0.0.1')).port}`;
  const streams = [];
  const person = () => {
    const jar = new Map();
    const headers = () => ({ Origin: base, Cookie: [...jar].map((c) => c.join('=')).join('; ') });
    const call = async (method, url, body, more = {}) => {
      const res = await fetch(base + url, { method, headers: { ...headers(), 'Content-Type': 'application/json', ...more }, body: body && JSON.stringify(body) });
      for (const c of res.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    return {
      call,
      get: (url) => call('GET', url),
      post: (url, body = {}) => call('POST', url, body),
      staff: async () => (await call('GET', '/api/me')).json.staff,
      async draw(at) {
        clock.now += 3600_000; // drawings far apart in time are not one drawing
        const o = [{ x: at, y: 0, p: 0.5 }, { x: at + 50, y: 50, p: 0.5 }];
        const r = await call('POST', `/api/canvases/${cid}/strokes`, { brush: 'pen', color: '#111111', opacity: 1, width: 4, seed: 1, ox: at, oy: 0, q: 0.125, pts: toBase64(encodePoints(o, at, 0, 0.125)) });
        assert.equal(r.status, 201);
        return r.json.stroke.id;
      },
      async listen() {
        const stop = new AbortController();
        streams.push(stop);
        const res = await fetch(`${base}/api/events?canvas=${cid}`, { headers: headers(), signal: stop.signal });
        const heard = [];
        (async () => {
          const text = new TextDecoder();
          for await (const chunk of res.body) for (const m of text.decode(chunk).matchAll(/event: reports\ndata: (.*)\n/g)) heard.push(JSON.parse(m[1]));
        })().catch(() => {});
        return heard;
      },
    };
  };
  try {
    const master = person();
    await master.post('/master/login', { password: 'pw' });
    const invite = (await master.post('/master/api/moderators/invite', { label: 'm' })).json.invitePath;
    const mod = person();
    assert.equal((await mod.post(invite, { username: 'mia', password: 'modpassword1' })).status, 201);
    await run({ app, cid, clock, sent, person, master, mod, dir, answer: (s) => { status = s; } });
  } finally {
    for (const s of streams) s.abort();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const report = (who, strokeId) => who.post('/api/reports', { strokeId, reason: 'other' });

test('a report shows up in the menu of moderators at once, and nobody else learns of it', async () => {
  await house(async ({ cid, person, master, mod }) => {
    const ann = person(), bob = person();
    const mark = await ann.draw(0);
    assert.deepEqual([(await mod.staff()).reports, (await mod.staff()).reportsAt], [0, '/mod']);
    const [modHears, masterHears, bobHears] = [await mod.listen(), await master.listen(), await bob.listen()];
    await report(bob, mark);
    await report(ann, mark); // the same drawing again is no news
    await pause(50);
    for (const heard of [modHears, masterHears]) assert.deepEqual(heard, [{ reports: 1, canvasId: cid, isNew: true }]);
    assert.deepEqual(bobHears, []);
    assert.equal((await bob.get('/api/me')).json.staff, undefined);
    assert.equal((await mod.staff()).reportsAt, `/mod/canvas/${cid}#reports`);
    assert.equal((await master.staff()).reportsAt, `/master/canvas/${cid}#reports`);

    const [r] = (await mod.get(`/mod/api/canvases/${cid}/reports`)).json.reports;
    assert.equal((await mod.post(`/mod/api/reports/${r.reportId}`, { decision: 'dismiss' })).status, 200);
    await pause(50);
    assert.deepEqual(masterHears.at(-1), { reports: 0, canvasId: null, isNew: false });
    assert.equal((await mod.staff()).reports, 0);

    await report(bob, await ann.draw(5000));
    await pause(30);
    assert.equal((await master.staff()).reports, 1);
    const [next] = (await mod.get(`/mod/api/canvases/${cid}/reports`)).json.reports;
    await master.post('/master/api/strokes/remove', { ids: next.strokeIds });
    await pause(50);
    assert.equal(modHears.at(-1).reports, 0, 'a deleted drawing waits for nobody');
  });
});

test('a notification reaches the devices that asked for it, sealed and signed, and ends with the sign-in', async () => {
  await house(async ({ app, cid, clock, sent, person, master, mod, answer, dir }) => {
    const ann = person(), bob = person();
    const phone = device('phone'), desk = device('desk');
    assert.equal((await bob.post('/api/notify', phone.sub)).status, 404);
    assert.equal((await mod.call('POST', '/api/notify', phone.sub, { Origin: 'https://evil.example' })).status, 403);
    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x', 7]) {
      assert.equal((await mod.post('/api/notify', { ...phone.sub, endpoint })).status, 400, String(endpoint));
    }
    assert.equal((await mod.post('/api/notify', { ...phone.sub, keys: { p256dh: b64(Buffer.alloc(65, 4)), auth: phone.sub.keys.auth } })).status, 400);
    assert.equal((await mod.staff()).notify, false);
    assert.equal((await mod.post('/api/notify', phone.sub)).status, 201);
    assert.equal((await master.post('/api/notify', desk.sub)).status, 201);
    assert.equal((await mod.staff()).notify, true);

    await report(bob, await ann.draw(0));
    await pause(80);
    assert.deepEqual(sent.map((s) => s.url).sort(), [desk.sub.endpoint, phone.sub.endpoint]);
    const toPhone = sent.find((s) => s.url === phone.sub.endpoint);
    assert.deepEqual(phone.open(toPhone.body), { reports: 1, url: `/mod/canvas/${cid}#reports` });
    assert.equal(desk.open(sent.find((s) => s.url === desk.sub.endpoint).body).url, `/master/canvas/${cid}#reports`);

    const [, token, key] = toPhone.headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
    assert.equal(key, (await mod.staff()).pushKey);
    const raw = Buffer.from(key, 'base64url');
    const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33)) } });
    const [head, claims, signature] = token.split('.');
    assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
    const said = JSON.parse(Buffer.from(claims, 'base64url'));
    assert.equal(said.aud, 'https://fcm.googleapis.com');
    assert.match(said.sub, /^https:\/\/127\.0\.0\.1/);
    assert.ok(said.exp > clock.now / 1000 && said.exp <= clock.now / 1000 + 24 * 3600);
    assert.equal(fs.statSync(path.join(dir, 'push.key')).mode & 0o777, 0o600);

    // Another one soon after waits its turn; a device that is gone is forgotten; who signed out hears nothing
    sent.length = 0;
    const second = await ann.draw(5000);
    answer(410);
    await report(bob, second);
    await pause(80);
    assert.equal(sent.length, 2);
    assert.equal(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM push_devices').get().n, 0);
    answer(201);
    sent.length = 0;
    await mod.post('/api/notify', phone.sub);
    await master.post('/api/notify', desk.sub);
    await mod.post('/mod/logout');
    const third = await ann.draw(10000);
    await report(bob, third);
    await pause(80);
    assert.deepEqual(sent.map((s) => s.url), [desk.sub.endpoint]);
    sent.length = 0;
    assert.equal((await master.call('DELETE', '/api/notify')).status, 200);
    await report(bob, await ann.draw(15000));
    await pause(80);
    assert.equal(sent.length, 0);
  });
});

test('many reports at once make one notification', async () => {
  await house(async ({ sent, person, mod, clock }) => {
    const ann = person(), bob = person();
    await mod.post('/api/notify', device('phone').sub);
    const marks = [await ann.draw(0), await ann.draw(5000), await ann.draw(10000)];
    clock.now += 1000;
    for (const m of marks) assert.equal((await report(bob, m)).status, 201);
    await pause(80);
    assert.equal(sent.length, 1);
  });
});

test('sealing gives exactly what RFC 8291 gives for its example', () => {
  const body = seal('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url') });
  assert.equal(b64(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  assert.ok(isPushAddress('https://web.push.apple.com/abc') && isPushAddress('https://updates.push.services.mozilla.com/wpush/v2/x'));
  assert.ok(!arePushKeys(null) && !arePushKeys({}));
});

test('the device shows one notification with the number, and a tap opens the list', async () => {
  const on = {}, shown = [], opened = [];
  const self = {
    addEventListener: (name, fn) => { on[name] = fn; },
    registration: { showNotification: async (title, o) => { shown.push([title, o.body, o.tag, o.data.url]); } },
    navigator: {}, location: { origin: 'https://canvas.example' }, clients: { openWindow: async (url) => { opened.push(url); } },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, Promise });
  const run = async (name, event) => { const wait = []; on[name]({ ...event, waitUntil: (p) => wait.push(p) }); await Promise.all(wait); };
  await run('push', { data: { json: () => ({ reports: 3, url: '/x#reports' }) } });
  await run('push', { data: { json: () => JSON.parse('nonsense') } });
  await run('push', { data: null });
  assert.deepEqual(shown, [['Infinite Canvas', '3 reports are waiting.', 'reports', '/x#reports'], ...Array(2).fill(['Infinite Canvas', 'A report is waiting.', 'reports', '/'])]);
  for (const url of ['/x#reports', 'https://evil.example/']) await run('notificationclick', { notification: { close() {}, data: { url } } });
  assert.deepEqual(opened, ['https://canvas.example/x#reports']);
});
