// Staying signed in: over restarts, for as long as somebody keeps coming back, and not a moment after it was ended.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';

const PASSWORD = 'the-owner-password';
const DAY = 24 * 3600_000;

async function house(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-stay-'));
  const clock = { now: Date.UTC(2027, 0, 1) };
  let app, base;
  const site = {
    clock,
    async open(password = PASSWORD) {
      if (app) await app.close();
      app = createApp({ env: { MASTER_PASSWORD: password }, dataDir: dir, now: () => clock.now });
      base = `http://127.0.0.1:${(await app.listen(0, '127.0.0.1')).port}`;
    },
    async req(method, url, { cookie = '', body } = {}) {
      const res = await fetch(base + url, {
        method, redirect: 'manual', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', origin: base, cookie },
      });
      const set = res.headers.getSetCookie();
      return { status: res.status, json: await res.json().catch(() => null), set, cookie: set.map((c) => c.split(';')[0]).join('; ') };
    },
    me: async (cookie) => (await site.req('GET', '/api/me', { cookie })).json,
    signIn: async (username, password) => (await site.req('POST', '/api/auth/login', { body: { username, password } })).cookie,
    rows: () => app.dbCtx.db.prepare('SELECT * FROM sign_ins').all(),
  };
  try {
    await site.open();
    const master = await site.signIn('master', PASSWORD);
    const invite = await site.req('POST', '/master/api/moderators/invite', { cookie: master, body: { label: 'M' } });
    const mod = (await site.req('POST', invite.json.invitePath, { body: { username: 'nora_mod', password: 'moderator-pass-1' } })).cookie;
    const user = (await site.req('POST', '/api/auth/register', { body: { username: 'pat_draws', password: 'artist-pass-123' } })).cookie;
    await run(site, { master, mod, user });
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a restart signs nobody out, and the database holds no token that would sign somebody in', async () => {
  await house(async (site, { master, mod, user }) => {
    const kept = JSON.stringify(site.rows());
    for (const cookie of [master, mod, user]) {
      for (const token of cookie.match(/[0-9a-f]{64}/g)) assert.ok(!kept.includes(token));
    }
    assert.ok(!kept.includes(PASSWORD));
    await site.open();
    assert.equal((await site.me(master)).staff.home, '/master');
    assert.equal((await site.me(mod)).staff.name, 'nora_mod');
    assert.equal((await site.me(user)).user.username, 'pat_draws');
  });
});

test('whoever keeps coming back stays signed in; whoever stays away for a month does not', async () => {
  await house(async (site, { master, mod, user }) => {
    assert.deepEqual((await site.req('GET', '/api/me', { cookie: master })).set.filter((c) => c.startsWith('master=')), [], 'not sent again the same day');
    for (let i = 0; i < 4; i++) {
      site.clock.now += 20 * DAY;
      const r = await site.req('GET', i % 2 ? '/api/me' : '/master/api/flagged', { cookie: master });
      const sent = r.set.find((c) => c.startsWith('master='));
      assert.equal(sent.split(';')[0], master.match(/master=[0-9a-f]+/)[0], 'the same token, with a new end');
      assert.match(sent, /HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000/);
      assert.equal((await site.me(master)).staff.home, '/master');
    }
    assert.equal((await site.me(mod)).staff, undefined);
    assert.equal((await site.me(user)).user, null);
    assert.equal((await site.req('GET', '/mod/api/flagged', { cookie: mod })).status, 404);
    site.clock.now += 30 * DAY;
    assert.equal((await site.me(master)).staff, undefined);
    await site.signIn('pat_draws', 'artist-pass-123');
    assert.equal(site.rows().length, 1, 'ended ones are cleared away');
  });
});

test('signing out, revoking and a new password end a sign-in for good', async () => {
  await house(async (site, { master, mod, user }) => {
    const phone = await site.signIn('nora_mod', 'moderator-pass-1');
    const other = await site.signIn('master', PASSWORD);
    await site.req('POST', '/api/auth/logout', { cookie: user, body: {} });
    assert.equal((await site.me(user)).user, null);
    await site.req('POST', '/master/logout', { cookie: other, body: {} });
    assert.equal((await site.me(other)).staff, undefined);
    assert.equal((await site.me(master)).staff.home, '/master', 'only the device that signed out');

    const { id } = (await site.req('GET', '/master/api/moderators', { cookie: master })).json.moderators[0];
    await site.req('POST', `/master/api/moderators/${id}/revoke`, { cookie: master, body: {} });
    await site.open();
    for (const cookie of [mod, phone]) assert.equal((await site.me(cookie)).staff, undefined);

    await site.open('another-password');
    assert.equal((await site.me(master)).staff, undefined);
    assert.equal((await site.req('GET', '/master/api/flagged', { cookie: master })).status, 404);
  });
});

test('a token opens only the door it was made for', async () => {
  await house(async (site, { user, mod }) => {
    const token = (cookie) => cookie.match(/[0-9a-f]{64}/)[0];
    assert.equal((await site.me(`master=${token(user)}`)).staff, undefined);
    assert.equal((await site.me(`mod=${token(user)}`)).staff, undefined);
    assert.equal((await site.me(`master=${token(mod)}`)).staff, undefined);
  });
});
