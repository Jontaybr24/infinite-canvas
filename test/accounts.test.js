import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

function makeStroke(x0, y0, x1, y1, extra = {}) {
  const q = 0.125;
  const pts = [{ x: x0, y: y0, p: 0.5 }, { x: x1, y: y1, p: 0.5 }];
  return {
    brush: 'pen',
    color: '#111111',
    opacity: 1,
    width: 5,
    seed: 19,
    ox: x0,
    oy: y0,
    q,
    pts: toBase64(encodePoints(pts, x0, y0, q)),
    ...extra,
  };
}

function makeClient(port) {
  let cookies = {};
  const base = `http://127.0.0.1:${port}`;
  return {
    async raw(method, urlPath) {
      const res = await fetch(`${base}${urlPath}`, { method, headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } });
      assert.equal(res.status, 200);
      return Buffer.from(await res.arrayBuffer());
    },
    async req(method, urlPath, { body, headers = {} } = {}) {
      const hdrs = { ...headers };
      const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
      if (ck) hdrs.cookie = ck;
      const res = await fetch(`${base}${urlPath}`, {
        method,
        headers: body !== undefined ? { 'content-type': 'application/json', ...hdrs } : hdrs,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        redirect: 'manual',
      });
      for (const sc of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
        const part = sc.split(';')[0];
        const eq = part.indexOf('=');
        if (eq > 0) {
          const k = part.slice(0, eq).trim(), v = part.slice(eq + 1).trim();
          if (!v) delete cookies[k]; else cookies[k] = v;
        }
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, text, json };
    },
  };
}

test('optional user accounts, bookmarks, artwork attribution choice, isolated lockout, and one sign-in screen', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-accounts-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${port}`;
    const master = makeClient(port);
    const alice = makeClient(port);
    const bob = makeClient(port);

    // One sign-in page for everybody; the old staff addresses lead there
    for (const p of ['/login', '/signup']) {
      const page = await alice.req('GET', p);
      assert.equal(page.status, 200, `${p} status`);
      assert.match(page.text, /auth-card/, `${p} card`);
      assert.match(page.text, /infinity-track/, `${p} infinity`);
    }
    for (const p of ['/master/login', '/admin/login', '/mod/login']) assert.equal((await alice.req('GET', p)).status, 303, p);

    // Master starts a canvas
    assert.equal((await master.req('POST', '/master/login', { body: { password: 'strong-master-pass-123' }, headers: { origin } })).status, 200);
    const start = await master.req('POST', '/master/api/canvases', { body: { title: 'Signed Art' }, headers: { origin } });
    const rootId = start.json.canvas.id;

    // Anonymous /api/me returns null user; anonymous bookmarking rejected with 401
    assert.equal((await alice.req('GET', '/api/me')).json.user, null);
    assert.equal((await alice.req('GET', '/api/bookmarks')).status, 401);

    // Alice signs up with displayName "Luna" and signArt=true
    const reg = await alice.req('POST', '/api/auth/register', {
      body: { username: 'alice_art', displayName: 'Luna', password: 'password-1234', signArt: true },
      headers: { origin },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.displayName, 'Luna');
    assert.equal(reg.json.user.signArt, true);
    assert.equal(reg.json.user.password_hash, undefined);

    // Alice draws a signed artwork at (50, 50)
    assert.equal((await alice.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(50, 50, 120, 50) })).status, 201);

    // Alice toggles signArt=false and draws an ANONYMOUS artwork far away at (2000, 2000)
    const upd = await alice.req('PATCH', '/api/me', { body: { signArt: false }, headers: { origin } });
    assert.equal(upd.status, 200);
    assert.equal(upd.json.user.signArt, false);
    assert.equal((await alice.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(2000, 2000, 2070, 2020) })).status, 201);

    // Gallery contributors credits "Luna" ONLY on the signed artwork, and keeps the unsigned drawing strictly anonymous!
    const contrib = await bob.req('GET', `/api/canvases/${rootId}/contributors?safe=1`);
    assert.equal(contrib.status, 200);
    assert.equal(contrib.json.drawings.length, 2);
    const signedDrawing = contrib.json.drawings.find((d) => Math.abs(d.x - 85) < 40);
    const anonDrawing = contrib.json.drawings.find((d) => Math.abs(d.x - 2035) < 40);
    assert.ok(signedDrawing && anonDrawing);
    assert.equal(signedDrawing.contributors[0].label, 'Luna');
    assert.equal(signedDrawing.contributors[0].isSigned, true);
    assert.equal(anonDrawing.contributors[0].label, 'Artist 1');
    assert.equal(anonDrawing.contributors[0].isSigned, false);

    // The list of artists keeps the two apart as well, also what she draws after signing out in the same browser
    assert.equal((await alice.req('PATCH', '/api/me', { body: { signArt: true }, headers: { origin } })).status, 200);
    assert.equal((await alice.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(90, 90, 160, 90) })).status, 201);
    assert.equal((await alice.req('POST', '/api/auth/logout', { headers: { origin } })).status, 200);
    assert.equal((await alice.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(4000, 4000, 4070, 4020) })).status, 201);
    const { artists, drawings } = (await bob.req('GET', `/api/canvases/${rootId}/contributors?safe=1`)).json;
    assert.deepEqual(artists.map((a) => [a.label, a.isSigned, a.strokeCount]), [['Luna', true, 2], ['Artist 1', false, 2]]);
    const lunas = artists[0].artistNumber;
    for (const d of drawings) assert.equal(d.contributors.some((c) => c.artistNumber === lunas), d.x < 1000, `at ${d.x}`);
    // Neither does the frame around a drawing: signed and unsigned marks that touch have frames of their own
    const at = async (x) => {
      const { stroke } = (await alice.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(x, 7000, x + 80, 7000) })).json;
      return (await bob.req('GET', `/api/strokes/${stroke.id}/outline`)).json.bbox;
    };
    const unsigned = await at(7000);
    assert.equal((await alice.req('POST', '/api/auth/login', { body: { username: 'alice_art', password: 'password-1234' }, headers: { origin } })).status, 200);

    const signed = await at(7070);
    assert.ok(unsigned.maxx < 7100 && signed.minx > 7050 && signed.maxx > 7140, JSON.stringify([unsigned, signed]));
    const file = await master.raw('GET', `/master/api/canvases/${rootId}/export`);
    const numbers = gunzipSync(file).toString().trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.pts && l.oy === 7000).map((l) => l.a);
    assert.equal(new Set(numbers).size, 2, 'and an exported canvas numbers them as two artists');

    // Alice saves a 3D bookmark and lists it; Bob cannot delete Alice's bookmark
    const bm = await alice.req('POST', '/api/bookmarks', {
      body: { canvasId: rootId, solid: 'cube', face: 3, x: 50, y: 50, z: 1.5, label: 'My Luna Star' },
      headers: { origin },
    });
    assert.equal(bm.status, 201);
    assert.equal(bm.json.bookmark.solid, 'cube');
    assert.equal(bm.json.bookmark.face, 3);
    const bmList = await alice.req('GET', '/api/bookmarks');
    assert.equal(bmList.json.bookmarks.length, 1);

    assert.equal((await bob.req('POST', '/api/auth/register', {
      body: { username: 'bob_art', password: 'password-1234' },
      headers: { origin },
    })).status, 201);
    assert.equal((await bob.req('DELETE', `/api/bookmarks/${bm.json.bookmark.id}`, { headers: { origin } })).status, 404);
    assert.equal((await alice.req('DELETE', `/api/bookmarks/${bm.json.bookmark.id}`, { headers: { origin } })).status, 200);

    // Logout & re-login; verify user login CANNOT reset master lockout bucket
    assert.equal((await alice.req('POST', '/api/auth/logout', { headers: { origin } })).status, 200);
    assert.equal((await alice.req('GET', '/api/me')).json.user, null);
    for (let i = 0; i < 4; i++) {
      assert.equal((await alice.req('POST', '/master/login', { body: { password: 'wrong' }, headers: { origin } })).status, 401);
    }
    assert.equal((await alice.req('POST', '/api/auth/login', { body: { username: 'alice_art', password: 'password-1234' }, headers: { origin } })).status, 200);
    assert.equal((await alice.req('POST', '/master/login', { body: { password: 'wrong' }, headers: { origin } })).status, 401);
    assert.equal((await alice.req('POST', '/master/login', { body: { password: 'wrong' }, headers: { origin } })).status, 429);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
