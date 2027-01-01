import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { displayNameProblem, isReservedName, plainName } from '../src/names.js';

const MASTER = 'the-real-master-pass';
const MOD_PASS = 'moderator-pass-1';
const USER_PASS = 'artist-pass-123';

async function site(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-signin-'));
  const app = createApp({ env: { MASTER_PASSWORD: MASTER, TRUST_PROXY: '1' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  let ip = 1;
  async function req(method, url, body, { cookie, origin = base, from } = {}) {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: {
        'content-type': body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json', origin,
        'x-forwarded-for': from || `10.0.${ip >> 8}.${ip++ & 255}`, // a fresh network, so lockouts stay out of the way
        ...(cookie ? { cookie } : {}),
      },
      body: body === undefined || body instanceof URLSearchParams ? body : JSON.stringify(body),
    });
    const text = await res.text();
    const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    let json = null;
    try { json = JSON.parse(text); } catch { /* a page */ }
    return { status: res.status, json, text, location: res.headers.get('location'), cookies, cookie: cookies.join('; ') };
  }
  req.form = (url, fields, opts) => req('POST', url, new URLSearchParams(fields), opts);
  try {
    const master = await req('POST', '/api/auth/login', { username: 'master', password: MASTER });
    const invite = await req('POST', '/master/api/moderators/invite', { label: 'M' }, { cookie: master.cookie });
    const mod = await req('POST', invite.json.invitePath, { username: 'Nora_Mod', password: MOD_PASS });
    assert.equal(mod.status, 201);
    const user = await req('POST', '/api/auth/register', { username: 'pat_draws', password: USER_PASS });
    assert.equal(user.status, 201);
    await run({ req, master, mod, user });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ODD_NAMES = [
  '😀', '👑', '♾️', '🧑‍🎨', 'master😀', '😀master', 'mаster' /* Cyrillic a */, 'ｍａｓｔｅｒ', 'ᴍaster', 'maſter', 'MASTEЯ',
  'master\u200b', '\u202emaster', 'master ', ' master', 'master\n', 'master\0', 'mas\u0301ter', '', ' ', '\0',
  "' OR 1=1 --", 'master"', '%', '_', '*', '__proto__', 'constructor', 'toString', '../master', 'admin', 'root', 'mod', 'moderator',
  'x'.repeat(5000), null, undefined, true, false, 0, 1, -1, 1e999, [], ['master'], {}, { toString: 'master' }, { $ne: null }, [['master']],
];

test('odd names, with any password, never sign anybody in', async () => {
  await site(async ({ req }) => {
    for (const username of ODD_NAMES) {
      for (const password of [MASTER, MOD_PASS, '', '😀', null, [MASTER], { length: 1 }]) {
        const r = await req('POST', '/api/auth/login', { username, password });
        assert.equal(r.status, 401, `${JSON.stringify(username)} / ${JSON.stringify(password)}`);
        assert.deepEqual(r.cookies, []);
        assert.deepEqual(Object.keys(r.json), ['error']);
      }
    }
    for (const body of [undefined, null, [], 'master', 7, { role: 'master', password: MASTER }, { username: 'pat_draws', password: USER_PASS + 'x', role: 'master', kind: 'master' }]) {
      const r = await req('POST', '/api/auth/login', body);
      assert.ok(r.status === 401 || r.status === 400, `${JSON.stringify(body)} gave ${r.status}`);
      assert.deepEqual(r.cookies, []);
    }
  });
});

test('the right name needs its own password, and only staff get staff access', async () => {
  await site(async ({ req }) => {
    for (const [username, password] of [
      ['master', MOD_PASS], ['master', USER_PASS], ['master', [MASTER]], ['master', '😀'], ['nora_mod', MASTER], ['nora_mod', USER_PASS],
      ['pat_draws', MASTER], ['pat_draws', MOD_PASS],
    ]) {
      const r = await req('POST', '/api/auth/login', { username, password });
      assert.equal(r.status, 401, `${username} / ${password}`);
      assert.deepEqual(r.cookies, []);
    }
    const master = await req('POST', '/api/auth/login', { username: 'Master', password: MASTER });
    assert.deepEqual([master.status, master.json.home, master.json.user], [200, '/master', null]);
    const mod = await req('POST', '/api/auth/login', { username: 'NORA_MOD', password: MOD_PASS });
    assert.deepEqual([mod.status, mod.json.home], [200, '/mod']);
    const user = await req('POST', '/api/auth/login', { username: 'pat_draws', password: USER_PASS });
    assert.deepEqual([user.status, user.json.home, user.json.user.username], [200, undefined, 'pat_draws']);

    const reach = async (cookie) => [
      (await req('GET', '/master/api/overview', undefined, { cookie })).status,
      (await req('GET', '/mod/api/overview', undefined, { cookie })).status,
    ];
    assert.deepEqual(await reach(master.cookie), [200, 200]);
    assert.deepEqual(await reach(mod.cookie), [404, 200]);
    assert.deepEqual(await reach(user.cookie), [404, 404]);
    for (const forged of [`master=${'0'.repeat(64)}`, 'master=😀', 'master=true', `master=${mod.cookie.split('=')[1]}`, `mod=${user.cookie.split('=')[1]}`]) {
      assert.deepEqual(await reach(encodeURI(forged)), [404, 404], forged);
    }

    // Public pages learn who is signed in, and only the person themselves is told about a dashboard
    const me = async (cookie) => (await req('GET', '/api/me', undefined, { cookie })).json;
    const { pushKey, ...staff } = (await me(master.cookie)).staff;
    assert.match(pushKey, /^[\w-]{87}$/);
    assert.deepEqual(staff, { name: 'Master', home: '/master', reports: 0, reportsAt: '/master', notify: false });
    assert.equal((await me(master.cookie)).user, null);
    assert.deepEqual((await me(mod.cookie)).staff, { name: 'Nora_Mod', home: '/mod', reports: 0, reportsAt: '/mod', notify: false, pushKey });
    assert.equal('staff' in await me(user.cookie), false);
    assert.deepEqual(await me(), { user: null });
  });
});

test('staff names cannot be taken or imitated', async () => {
  await site(async ({ req, master }) => {
    for (const username of ['master', 'Master', 'ADMIN', 'moderator', 'mod', '_master_', 'nora_mod', 'Nora_Mod']) {
      assert.equal((await req('POST', '/api/auth/register', { username, password: USER_PASS })).status, 409, username);
    }
    for (const username of ['😀😀😀', 'mаster', 'a b c', 'ab', 'x'.repeat(25), ['abc'], null]) {
      assert.equal((await req('POST', '/api/auth/register', { username, password: USER_PASS })).status, 400, String(username));
    }
    for (const username of ['master', 'pat_draws', 'Admin']) {
      const invite = await req('POST', '/master/api/moderators/invite', { label: 'X' }, { cookie: master.cookie });
      assert.equal((await req('POST', invite.json.invitePath, { username, password: MOD_PASS })).status, 409, username);
    }
    for (const displayName of ['Master', 'M a s t e r', 'ｍｏｄｅｒａｔｏｒ', '★ Admin ★', 'ab\u202ecd', 'a\0b', 'x\u200by']) {
      assert.equal((await req('POST', '/api/auth/register', { username: 'fine_name', displayName, password: USER_PASS })).status, 400, displayName);
    }
    assert.equal(displayNameProblem('Luna 🌙'), null);
    assert.equal(displayNameProblem('Zoë 🧑‍🎨'), null);
    assert.equal(plainName('Pat_1'), 'pat_1');
    assert.equal(isReservedName('mo-d'), true);
  });
});

test('guessing is stopped, also when many tries arrive at once', async () => {
  await site(async ({ req }) => {
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => req('POST', '/api/auth/login', { username: 'nora_mod', password: `guess-${i}` }, { from: '192.0.2.1' })));
    assert.equal(burst.filter((r) => r.status === 401).length, 5);
    assert.equal(burst.filter((r) => r.status === 429).length, 7);
    assert.equal((await req('POST', '/api/auth/login', { username: 'nora_mod', password: MOD_PASS }, { from: '192.0.2.1' })).status, 429);

    // Signing in to your own account does not give new tries on somebody else's
    const from = '192.0.2.2';
    for (let i = 0; i < 4; i++) await req('POST', '/api/auth/login', { username: 'nora_mod', password: 'no' }, { from });
    assert.equal((await req('POST', '/api/auth/login', { username: 'pat_draws', password: USER_PASS }, { from })).status, 200);
    assert.equal((await req('POST', '/api/auth/login', { username: 'nora_mod', password: 'no' }, { from })).status, 401);
    assert.equal((await req('POST', '/api/auth/login', { username: 'nora_mod', password: MOD_PASS }, { from })).status, 429);

    assert.equal((await req('POST', '/api/auth/login', { username: 'master', password: MASTER }, { origin: 'http://evil.example' })).status, 403);
  });
});

test('the owner picks a username once, with the Master Password, and signs in with it from then on', async () => {
  await site(async ({ req, mod }) => {
    const init = async (fields, { origin, from } = {}) => req.form('/master/init', fields, { origin, from });
    const login = (username, password) => req('POST', '/api/auth/login', { username, password });
    const page = await req('GET', '/master/init');
    assert.equal(page.status, 200);
    assert.match(page.text, /Master Password/);

    for (const [fields, status] of [
      [{ username: 'zoe_owner', password: 'wrong' }, 401], [{ username: 'zoe_owner' }, 401], [{ username: 'zoe_owner', password: '😀' }, 401],
      [{ username: '😀', password: MASTER }, 400], [{ username: 'mаster', password: MASTER }, 400], [{ username: '', password: MASTER }, 400],
      [{ username: 'pat_draws', password: MASTER }, 409], [{ username: 'NORA_mod', password: MASTER }, 409],
    ]) {
      const r = await init(fields);
      assert.equal(r.status, status, JSON.stringify(fields));
      assert.deepEqual(r.cookies, []);
    }
    assert.doesNotMatch((await init({ username: '"><script>', password: 'x' })).text, /"><script>/);
    assert.equal((await init({ username: 'zoe_owner', password: MASTER }, { origin: 'http://evil.example' })).status, 403);
    for (let i = 0; i < 5; i++) await init({ username: 'zoe_owner', password: `no-${i}` }, { from: '192.0.2.9' });
    assert.equal((await init({ username: 'zoe_owner', password: MASTER }, { from: '192.0.2.9' })).status, 429);
    assert.equal((await login('master', MASTER)).status, 200, 'the old name works until a new one is chosen');

    const both = await Promise.all([init({ username: 'Zoe_Owner', password: MASTER }), init({ username: 'second', password: MASTER })]);
    assert.deepEqual(both.map((r) => r.location).sort(), ['/login', '/master'], 'only one of two wins');
    const winner = both.find((r) => r.location === '/master');
    const name = winner === both[0] ? 'zoe_owner' : 'second';
    assert.equal((await req('GET', '/master/api/overview', undefined, { cookie: winner.cookie })).status, 200);
    assert.equal((await req('GET', '/api/me', undefined, { cookie: winner.cookie })).json.staff.name, name);

    assert.equal((await req('GET', '/master/init')).location, '/login', 'the page is gone');
    assert.equal((await init({ username: 'thief', password: MASTER })).location, '/login');
    assert.equal((await login('thief', MASTER)).status, 401);
    assert.equal((await login('master', MASTER)).status, 401);
    assert.equal((await login('😀', MASTER)).status, 401);
    assert.equal((await login(name, MOD_PASS)).status, 401);
    const back = await login(name.toUpperCase(), MASTER);
    assert.deepEqual([back.status, back.json.home], [200, '/master']);
    assert.equal((await req('POST', '/master/login', { password: MASTER })).status, 401, 'the password alone is no longer enough');
    assert.equal((await req('POST', '/master/login', { username: name, password: MASTER })).status, 200);
    assert.equal((await req('POST', '/api/auth/register', { username: name, password: USER_PASS })).status, 409);
    assert.equal((await req('GET', '/master/api/overview', undefined, { cookie: mod.cookie })).status, 404);

    // Too many tries look the same for the owner's name as for any other, so nobody can find it that way
    for (const [i, who] of [name, 'nobody_here'].entries()) {
      const from = `192.0.2.${20 + i}`;
      const seen = [];
      for (let k = 0; k < 6; k++) seen.push((await req('POST', '/api/auth/login', { username: who, password: 'no' }, { from })).status);
      assert.deepEqual(seen, [401, 401, 401, 401, 401, 429], who);
    }
  });
});
