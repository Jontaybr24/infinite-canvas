import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createApp } from '../server.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

function reqJson(port, method, urlPath, { body, headers = {}, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const reqHeaders = {
      Host: `127.0.0.1:${port}`,
      ...headers,
    };
    if (cookie) reqHeaders.Cookie = cookie;
    if (payload !== null && !('Content-Type' in reqHeaders)) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payload !== null) reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let raw = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') raw = zlib.gunzipSync(raw);
        const text = raw.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function openSse(port, urlPath) {
  return new Promise((resolve, reject) => {
    const events = [];
    let buf = '';
    const waiters = [];
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: urlPath }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (!frame || frame.startsWith(':')) continue;
          let event = 'message';
          let data = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          const parsed = { event, data: data ? JSON.parse(data) : null };
          events.push(parsed);
          while (waiters.length > 0) waiters.shift()(parsed);
        }
      });
      resolve({
        status: res.statusCode,
        events,
        nextEvent(timeoutMs = 3000) {
          if (events.length > 0) return Promise.resolve(events.shift());
          return new Promise((resEv, rejEv) => {
            const t = setTimeout(() => rejEv(new Error('SSE timeout')), timeoutMs);
            waiters.push((ev) => {
              clearTimeout(t);
              const idx = events.indexOf(ev);
              if (idx >= 0) events.splice(idx, 1);
              resEv(ev);
            });
          });
        },
        close() {
          req.destroy();
          res.destroy();
        },
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function extractCookie(headers, name) {
  const list = headers['set-cookie'] || [];
  for (const c of list) {
    if (c.startsWith(`${name}=`)) return c.split(';')[0];
  }
  return '';
}

function makeStroke({ x0 = 0, y0 = 0, x1 = 40, y1 = 0, width = 6 } = {}) {
  const q = 0.125;
  const pts = [{ x: x0, y: y0, p: 0.5 }, { x: x1, y: y1, p: 0.5 }];
  return {
    brush: 'pen',
    color: '#112233',
    opacity: 0.9,
    width,
    seed: 7,
    ox: x0,
    oy: y0,
    q,
    pts: toBase64(encodePoints(pts, x0, y0, q)),
  };
}

test('admin disabled when MASTER_PASSWORD is empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-noadm-'));
  const app = createApp({ env: { MASTER_PASSWORD: '' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  try {
    const r1 = await reqJson(port, 'GET', '/admin/login');
    const r2 = await reqJson(port, 'GET', '/admin');
    const r3 = await reqJson(port, 'POST', '/admin/login', {
      body: { password: '' },
      headers: { Origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(r1.status, 404);
    assert.equal(r2.status, 404);
    assert.equal(r3.status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('admin auth, lockout, origin check, security headers, path traversal, no admin leak', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-auth-'));
  let now = 1_700_000_000_000;
  const app = createApp({
    env: { MASTER_PASSWORD: 'secret-master-pass' },
    dataDir: dir,
    now: () => now,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;
  try {
    // Logged-out visits to /admin* (other than login) are 404, not redirect
    for (const p of ['/admin', '/admin/admin.js', '/admin/moderate.js', '/admin/api/overview']) {
      const r = await reqJson(port, 'GET', p);
      assert.equal(r.status, 404, `${p} should be 404`);
      assert.equal(r.headers['x-robots-tag'], 'noindex');
      assert.equal(r.headers['cache-control'], 'no-store');
    }

    // Foreign Origin refused on login
    const badOriginLogin = await reqJson(port, 'POST', '/admin/login', {
      body: { password: 'secret-master-pass' },
      headers: { Origin: 'http://evil.example' },
    });
    assert.equal(badOriginLogin.status, 403);

    // 5 wrong attempts -> 401, 6th -> 429 lockout
    for (let i = 0; i < 5; i++) {
      const r = await reqJson(port, 'POST', '/admin/login', {
        body: { password: 'wrong' },
        headers: { Origin: origin },
      });
      assert.equal(r.status, 401);
    }
    const locked = await reqJson(port, 'POST', '/admin/login', {
      body: { password: 'secret-master-pass' },
      headers: { Origin: origin },
    });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers['retry-after']) > 0);

    // Advance 16 minutes -> lockout clears, login succeeds
    now += 16 * 60 * 1000;
    const okLogin = await reqJson(port, 'POST', '/admin/login', {
      body: { password: 'secret-master-pass' },
      headers: { Origin: origin },
    });
    assert.equal(okLogin.status, 200);
    const masterCookie = extractCookie(okLogin.headers, 'master');
    assert.ok(masterCookie.startsWith('master='));

    // Every admin write refuses without cookie or with foreign Origin
    const writeEndpoints = [
      ['POST', '/admin/api/canvases', { title: 'Test' }],
      ['PATCH', '/admin/api/canvases/1', { title: 'Rename' }],
      ['POST', '/admin/api/canvases/1/close', {}],
      ['POST', '/admin/api/strokes/remove', { ids: [1] }],
      ['POST', '/admin/api/strokes/restore', { ids: [1] }],
      ['POST', '/admin/logout', {}],
    ];
    for (const [m, p, b] of writeEndpoints) {
      const noCookie = await reqJson(port, m, p, { body: b, headers: { Origin: origin } });
      assert.equal(noCookie.status, 404, `${m} ${p} without cookie must be 404`);
      const foreign = await reqJson(port, m, p, {
        body: b,
        cookie: masterCookie,
        headers: { Origin: 'http://attacker.test' },
      });
      assert.equal(foreign.status, 403, `${m} ${p} foreign origin must be 403`);
    }

    // Security headers + path traversal + robots.txt + no "admin" in public responses
    const state = await reqJson(port, 'GET', '/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.headers['x-content-type-options'], 'nosniff');
    assert.match(state.headers['content-security-policy'], /default-src 'self'/);
    assert.match(state.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.match(state.headers['content-security-policy'], /base-uri 'none'/);
    assert.equal(state.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(/admin/i.test(state.text), false);

    const robots = await reqJson(port, 'GET', '/robots.txt');
    assert.equal(robots.status, 200);
    assert.equal(/admin/i.test(robots.text), false);

    for (const bad of ['/../server.js', '/%2e%2e/package.json', '/shared/../../server.js']) {
      const trav = await reqJson(port, 'GET', bad);
      assert.equal(trav.status, 404, `traversal ${bad} must be 404`);
    }

    // Content-Type enforcement and 16KB body limit
    const badCt = await reqJson(port, 'POST', '/api/canvases/1/strokes', {
      body: '{}',
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(badCt.status, 415);

    const bigBody = await reqJson(port, 'POST', '/api/canvases/1/strokes', {
      body: JSON.stringify({ pad: 'a'.repeat(20_000) }),
    });
    assert.equal(bigBody.status, 413);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SSE live stroke, master remove/restore on open & closed canvases, ETag rev bump, concurrent max_bytes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-live-'));
  let now = 1_700_000_000_000;
  const app = createApp({
    env: { MASTER_PASSWORD: 'pw' },
    dataDir: dir,
    now: () => now,
    overrides: { canvasMaxBytes: 300 }, // fits ~5 small strokes
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;
  let sse = null;
  try {
    const login = await reqJson(port, 'POST', '/admin/login', {
      body: { password: 'pw' },
      headers: { Origin: origin },
    });
    const masterCookie = extractCookie(login.headers, 'master');

    // Start first canvas
    const created = await reqJson(port, 'POST', '/admin/api/canvases', {
      body: { title: 'Canvas One' },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(created.status, 201);
    const cid = created.json.canvas.id;

    // Subscribe to SSE for this canvas
    sse = await openSse(port, `/api/events?canvas=${cid}`);
    assert.equal(sse.status, 200);

    // Visitor posts a stroke -> SSE receives 'stroke'
    const post1 = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: makeStroke({ x0: 10, x1: 30 }),
    });
    assert.equal(post1.status, 201);
    const sidCookie = extractCookie(post1.headers, 'sid');
    assert.ok(sidCookie.startsWith('sid='));
    assert.equal(/session_id|ip_key|admin/i.test(post1.text), false);

    const evStroke = await sse.nextEvent();
    assert.equal(evStroke.event, 'stroke');
    assert.equal(evStroke.data.stroke.id, post1.json.stroke.id);

    // Master removes on open canvas -> SSE receives 'remove'
    const remOpen = await reqJson(port, 'POST', '/admin/api/strokes/remove', {
      body: { ids: [post1.json.stroke.id] },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(remOpen.status, 200);
    const evRem1 = await sse.nextEvent();
    assert.equal(evRem1.event, 'remove');
    assert.deepEqual(evRem1.data.ids, [post1.json.stroke.id]);

    // Master restores on open canvas -> SSE receives 'restore'
    const restOpen = await reqJson(port, 'POST', '/admin/api/strokes/restore', {
      body: { ids: [post1.json.stroke.id] },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(restOpen.status, 200);
    const evRest1 = await sse.nextEvent();
    assert.equal(evRest1.event, 'restore');
    assert.equal(evRest1.data.strokes[0].id, post1.json.stroke.id);

    // Concurrent posts at the size limit never pass max_bytes!
    const concurrent = await Promise.all(
      Array.from({ length: 12 }, (_, i) => reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
        body: makeStroke({ x0: i * 10, x1: i * 10 + 15 }),
        cookie: masterCookie, // master bypasses burst rate so all 12 race the DB limit
      })),
    );
    const okCount = concurrent.filter((r) => r.status === 201).length;
    const closedCount = concurrent.filter((r) => r.status === 409).length;
    assert.ok(okCount >= 1 && closedCount >= 1);
    const finalCanvas = (await reqJson(port, 'GET', `/api/canvases/${cid}`)).json.canvas;
    assert.equal(finalCanvas.state, 'closed');
    assert.equal(finalCanvas.closeReason, 'full');
    assert.ok(finalCanvas.bytes <= 300, `bytes ${finalCanvas.bytes} exceeded max_bytes 300`);

    // Drain queued SSE events from the concurrent writes
    sse.events.length = 0;

    // Closed tile gets ETag with rev, returns 304 on match, and changes on moderation!
    const tile1 = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(tile1.status, 200);
    const etag1 = tile1.headers.etag;
    assert.ok(etag1);
    const tile304 = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`, {
      headers: { 'If-None-Match': etag1 },
    });
    assert.equal(tile304.status, 304);

    // Master removes & restores on CLOSED canvas -> viewer still gets SSE event & ETag changes!
    const remClosed = await reqJson(port, 'POST', '/admin/api/strokes/remove', {
      body: { ids: [post1.json.stroke.id] },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(remClosed.status, 200);
    const evRemClosed = await sse.nextEvent();
    assert.equal(evRemClosed.event, 'remove');

    const tile2 = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`, {
      headers: { 'If-None-Match': etag1 },
    });
    assert.equal(tile2.status, 200);
    assert.notEqual(tile2.headers.etag, etag1);

    // Restore on closed canvas
    const restClosed = await reqJson(port, 'POST', '/admin/api/strokes/restore', {
      body: { ids: [post1.json.stroke.id] },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(restClosed.status, 200);
    const evRestClosed = await sse.nextEvent();
    assert.equal(evRestClosed.event, 'restore');
  } finally {
    if (sse) sse.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('missed scheduled close is applied automatically on server startup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-missed-'));
  let now = 1_700_000_000_000;
  const app1 = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir, now: () => now });
  const { port: port1 } = await app1.listen(0, '127.0.0.1');
  try {
    const origin = `http://127.0.0.1:${port1}`;
    const login = await reqJson(port1, 'POST', '/admin/login', {
      body: { password: 'pw' },
      headers: { Origin: origin },
    });
    const cookie = extractCookie(login.headers, 'master');
    const c = await reqJson(port1, 'POST', '/admin/api/canvases', {
      body: { title: 'Will Miss', closesAt: now + 60_000 },
      cookie,
      headers: { Origin: origin },
    });
    assert.equal(c.json.canvas.state, 'open');
  } finally {
    await app1.close();
  }

    // Server restarts 2 minutes later -> missed scheduled close happens on startup
  now += 120_000;
  const app2 = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir, now: () => now });
  const { port: port2 } = await app2.listen(0, '127.0.0.1');
  try {
    const st = await reqJson(port2, 'GET', '/api/state');
    assert.equal(st.json.canvas.state, 'closed');
    assert.equal(st.json.canvas.closeReason, 'scheduled');
  } finally {
    await app2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('admin pages, JS gating, form login/logout, session-count, and public pages', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-pages-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;
  try {
    // Public HTML pages serve 200 without mentioning admin
    for (const p of ['/', '/gallery', '/gallery/1']) {
      const r = await reqJson(port, 'GET', p);
      assert.equal(r.status, 200, `${p} should be 200`);
      assert.equal(/admin/i.test(r.text), false, `${p} leaked admin`);
    }

    // Tab icon served on both /favicon.svg and /favicon.ico without 404
    for (const iconPath of ['/favicon.svg', '/favicon.ico']) {
      const icon = await reqJson(port, 'GET', iconPath);
      assert.equal(icon.status, 200, `${iconPath} should be 200`);
      assert.match(icon.headers['content-type'], /image\/svg\+xml/);
      assert.equal(/admin/i.test(icon.text), false);
    }

    // Old sign-in addresses lead to the one login page, which has no inline scripts and a same-origin
    // Referrer-Policy (no-referrer causes browsers to send Origin: null on HTML form POSTs)
    const oldLogin = await reqJson(port, 'GET', '/admin/login');
    assert.equal(oldLogin.status, 303);
    assert.equal(oldLogin.headers.location, '/login');
    const loginPage = await reqJson(port, 'GET', '/login');
    assert.equal(loginPage.status, 200);
    assert.equal(loginPage.headers['referrer-policy'], 'same-origin');
    assert.equal(/<script(?![^>]*\ssrc=)/i.test(loginPage.text), false);

    // Form login sets master cookie and redirects 303 -> /admin
    const formLogin = await reqJson(port, 'POST', '/admin/login', {
      body: 'password=pw',
      headers: {
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    });
    assert.equal(formLogin.status, 303);
    assert.equal(formLogin.headers.location, '/admin');
    const cookie = extractCookie(formLogin.headers, 'master');
    assert.ok(cookie.startsWith('master='));

    // Authenticated master can load dashboard, moderation page, and admin scripts
    for (const p of ['/admin', '/admin/admin.js', '/admin/moderate.js', '/admin/admin.css', '/admin/canvas/1']) {
      const r = await reqJson(port, 'GET', p, { cookie });
      assert.equal(r.status, 200, `master ${p} should be 200`);
      assert.equal(r.headers['x-robots-tag'], 'noindex');
    }

    // Create canvas, add two strokes by same visitor, verify overview & session-count
    const c = await reqJson(port, 'POST', '/admin/api/canvases', {
      body: { title: 'Mod Target' },
      cookie,
      headers: { Origin: origin },
    });
    const cid = c.json.canvas.id;
    const s1 = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, { body: makeStroke({ x0: 0, x1: 10 }) });
    const sidCookie = extractCookie(s1.headers, 'sid');
    const s2 = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: makeStroke({ x0: 20, x1: 220, width: 40 }),
      cookie: sidCookie,
    });
    const inkAfterDraw = s2.json.me.ink;
    const undoOk = await reqJson(port, 'DELETE', `/api/strokes/${s2.json.stroke.id}`, { cookie: sidCookie });
    assert.equal(undoOk.status, 200);
    assert.ok(undoOk.json.me && undoOk.json.me.ink > inkAfterDraw, 'DELETE undo should return refunded ink in me');
    // Re-add a second stroke so session-count below sees 2 live strokes
    await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: makeStroke({ x0: 20, x1: 30 }),
      cookie: sidCookie,
    });

    const ov = await reqJson(port, 'GET', '/admin/api/overview', { cookie });
    assert.equal(ov.status, 200);
    assert.equal(ov.json.openCanvas.id, cid);
    assert.equal(ov.json.strokesToday, 2);

    const sc = await reqJson(port, 'GET', `/admin/api/canvases/${cid}/session-count/${s1.json.stroke.id}`, { cookie });
    assert.equal(sc.status, 200);
    assert.equal(sc.json.count, 2);

    // Close canvas -> visitor cannot draw or undo after close
    await reqJson(port, 'POST', `/admin/api/canvases/${cid}/close`, {
      body: {},
      cookie,
      headers: { Origin: origin },
    });
    const postClosed = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: makeStroke({ x0: 40, x1: 50 }),
      cookie: sidCookie,
    });
    assert.equal(postClosed.status, 409);
    const undoClosed = await reqJson(port, 'DELETE', `/api/strokes/${s1.json.stroke.id}`, {
      cookie: sidCookie,
    });
    assert.equal(undoClosed.status, 409);

    // Logout invalidates master cookie
    const lo = await reqJson(port, 'POST', '/admin/logout', {
      body: {},
      cookie,
      headers: { Origin: origin },
    });
    assert.equal(lo.status, 200);
    const afterLo = await reqJson(port, 'GET', '/admin', { cookie });
    assert.equal(afterLo.status, 404);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one login page, moderator one-time invites, permissions, revocation, flagged API, timeRange, IPv6 /64 lockout, and 3000-ID restore', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-mod-'));
  let now = 1_750_000_000_000;
  const app = createApp({
    env: { MASTER_PASSWORD: 'master-pass', TRUST_PROXY: '1' },
    dataDir: dir,
    now: () => now,
  });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;
  try {
    // /master/login and /mod/login lead to the one login page, which names neither of them
    for (const p of ['/master/login', '/mod/login']) {
      const r = await reqJson(port, 'GET', p);
      assert.equal(r.status, 303, p);
      assert.equal(r.headers.location, '/login');
      assert.equal(r.headers['x-robots-tag'], 'noindex');
    }
    const loginHtml = await reqJson(port, 'GET', '/login');
    assert.equal(loginHtml.status, 200);
    assert.equal(/\/(master|mod|admin)\b/.test(loginHtml.text), false);

    // Unauthenticated /master and /mod routes return 404
    for (const p of ['/master', '/master/admin.js', '/mod', '/mod/mod.js', '/mod/api/overview']) {
      const r = await reqJson(port, 'GET', p);
      assert.equal(r.status, 404, `${p} must be 404 when signed out`);
    }

    // IPv6 /64 rotation shares login lockout on /master/login
    for (let i = 1; i <= 5; i++) {
      const bad = await reqJson(port, 'POST', '/master/login', {
        body: { password: 'nope' },
        headers: { Origin: origin, 'X-Forwarded-For': `2001:db8:cafe:1234::${i}` },
      });
      assert.equal(bad.status, 401);
    }
    const lockedV6 = await reqJson(port, 'POST', '/master/login', {
      body: { password: 'master-pass' },
      headers: { Origin: origin, 'X-Forwarded-For': '2001:db8:cafe:1234::9999' },
    });
    assert.equal(lockedV6.status, 429, 'rotating suffix inside same IPv6 /64 must still hit lockout');

    // Master form login from another IP redirects 303 -> /master
    const mLogin = await reqJson(port, 'POST', '/master/login', {
      body: 'password=master-pass',
      headers: {
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-Forwarded-For': '198.51.100.5',
      },
    });
    assert.equal(mLogin.status, 303);
    assert.equal(mLogin.headers.location, '/master');
    const masterCookie = extractCookie(mLogin.headers, 'master');
    assert.ok(masterCookie.startsWith('master='));

    // Start a canvas, add a stroke, verify GET /api/canvases/:id includes timeRange and tile includes t + v2 ETag
    const cRes = await reqJson(port, 'POST', '/master/api/canvases', {
      body: { title: 'Time & Mod Canvas' },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    const cid = cRes.json.canvas.id;
    const sRes = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: makeStroke({ x0: 10, y0: 10, x1: 60, y1: 10 }),
    });
    assert.equal(sRes.status, 201);
    assert.equal(sRes.json.stroke.t, now);

    const meta = await reqJson(port, 'GET', `/api/canvases/${cid}`);
    assert.equal(meta.status, 200);
    assert.equal(meta.json.canvas.timeRange.minAt, now);
    assert.equal(meta.json.canvas.timeRange.maxAt, now);

    const tile = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`);
    assert.equal(tile.status, 200);
    assert.equal(tile.json.strokes[0].t, now);

    // Master creates a one-time moderator invite
    const inv = await reqJson(port, 'POST', '/master/api/moderators/invite', {
      body: { label: 'Alice' },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(inv.status, 201);
    assert.match(inv.json.invitePath, /^\/mod\/invite\/[0-9a-f]{48}$/);

    // Invite page renders its form
    const invPage = await reqJson(port, 'GET', inv.json.invitePath);
    assert.equal(invPage.status, 200);
    assert.match(invPage.text, /auth-card/);
    assert.match(invPage.text, /Alice/);

    // Redeem one-time invite -> creates moderator + sets mod cookie
    const redeem = await reqJson(port, 'POST', inv.json.invitePath, {
      body: { username: 'alice_mod', password: 'strong-password-1', confirm: 'strong-password-1' },
      headers: { Origin: origin, 'X-Forwarded-For': '198.51.100.77' },
    });
    assert.equal(redeem.status, 201);
    const modCookie = extractCookie(redeem.headers, 'mod');
    assert.ok(modCookie.startsWith('mod='));

    // Replaying the same one-time invite fails with 410 Gone
    const replay = await reqJson(port, 'POST', inv.json.invitePath, {
      body: { username: 'bob_mod', password: 'strong-password-2', confirm: 'strong-password-2' },
      headers: { Origin: origin, 'X-Forwarded-For': '198.51.100.78' },
    });
    assert.equal(replay.status, 410);

    // Moderator can access /mod, /mod/api/overview, /mod/api/canvases/:id/flagged, remove & restore strokes
    const modOv = await reqJson(port, 'GET', '/mod/api/overview', { cookie: modCookie });
    assert.equal(modOv.status, 200);
    assert.equal(modOv.json.username, 'alice_mod');

    const modFlagged = await reqJson(port, 'GET', `/mod/api/canvases/${cid}/flagged`, { cookie: modCookie });
    assert.equal(modFlagged.status, 200);
    assert.equal(Array.isArray(modFlagged.json.items), true);

    const modRem = await reqJson(port, 'POST', '/mod/api/strokes/remove', {
      body: { ids: [sRes.json.stroke.id] },
      cookie: modCookie,
      headers: { Origin: origin },
    });
    assert.equal(modRem.status, 200);
    assert.deepEqual(modRem.json.removed, [sRes.json.stroke.id]);

    // Moderator CANNOT access master-only routes (start/close canvas, invites, /master*)
    for (const [m, p, b] of [
      ['POST', '/master/api/canvases', { title: 'Illegal' }],
      ['POST', `/master/api/canvases/${cid}/close`, {}],
      ['POST', '/master/api/moderators/invite', {}],
      ['GET', '/master/api/overview', undefined],
      ['GET', '/mod/admin.js', undefined],
    ]) {
      const denied = await reqJson(port, m, p, {
        body: b,
        cookie: modCookie,
        headers: { Origin: origin },
      });
      assert.equal(denied.status, 404, `moderator must get 404 on ${m} ${p}`);
    }

    // Restoring 3,000 IDs succeeds (does not fail with 413)
    const manyIds = Array.from({ length: 3000 }, (_, i) => i + 1);
    const bigRestore = await reqJson(port, 'POST', '/master/api/strokes/restore', {
      body: { ids: manyIds },
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(bigRestore.status, 200, '3000-ID restore must not 413');
    assert.ok(bigRestore.json.restored.includes(sRes.json.stroke.id));

    // Master revokes moderator -> open moderator session dies IMMEDIATELY
    const modList = await reqJson(port, 'GET', '/master/api/moderators', { cookie: masterCookie });
    const modId = modList.json.moderators[0].id;
    const rev = await reqJson(port, 'POST', `/master/api/moderators/${modId}/revoke`, {
      body: {},
      cookie: masterCookie,
      headers: { Origin: origin },
    });
    assert.equal(rev.status, 200);

    const afterRevoke = await reqJson(port, 'GET', '/mod/api/overview', { cookie: modCookie });
    assert.equal(afterRevoke.status, 404, 'revoked moderator session must terminate at once');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server-side Safe Mode flags complete drawings at every zoom, broadcasts live flags SSE, hides echoes, and persists Mark Safe overrides', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-http-safety-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${port}`;
  try {
    const login = await reqJson(port, 'POST', '/master/login', {
      body: { password: 'pw' },
      headers: { Origin: origin },
    });
    const cookie = extractCookie(login.headers, 'master');
    const cRes = await reqJson(port, 'POST', '/master/api/canvases', {
      body: { title: 'Safety Test' },
      cookie,
      headers: { Origin: origin },
    });
    const cid = cRes.json.canvas.id;

    // Open SSE stream to catch live retroactive flags when the last stroke finishes the word
    const sse = await openSse(port, `/api/events?canvas=${cid}`);
    const mkPoly = (pts) => {
      const q = 0.125;
      const pObjs = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
      return {
        brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: 1,
        ox: pObjs[0].x, oy: pObjs[0].y, q,
        pts: toBase64(encodePoints(pObjs, pObjs[0].x, pObjs[0].y, q)),
      };
    };
    // Draw FUCK one letter at a time around (100, 100)
    const wordStrokes = [
      [[100, 100], [100, 170]], [[100, 100], [136, 100]], [[100, 134], [128, 134]], // F
      [[150, 100], [150, 152], [160, 170], [178, 170], [188, 152], [188, 100]], // U
      [[238, 108], [218, 100], [202, 118], [200, 135], [202, 154], [218, 170], [238, 162]], // C
      [[252, 100], [252, 170]], [[288, 100], [253, 136], [288, 170]], // K (final stroke completes word!)
    ];
    const postedIds = [];
    let lastPost = null;
    for (const poly of wordStrokes) {
      lastPost = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, { body: mkPoly(poly) });
      assert.equal(lastPost.status, 201);
      postedIds.push(lastPost.json.stroke.id);
    }

    // Final stroke must retroactively flag ALL earlier strokes of FUCK
    assert.ok(Array.isArray(lastPost.json.flagUpdates) && lastPost.json.flagUpdates.length >= 6);
    const flaggedSet = new Set(lastPost.json.flagUpdates.filter((u) => u.f > 0).map((u) => u.id));
    for (const id of postedIds) assert.ok(flaggedSet.has(id), `stroke ${id} must be flagged when word completes`);

    // Drain SSE events and confirm a live 'flags' event arrived
    let sawFlagsEv = false;
    const deadline = Date.now() + 1500;
    while (!sawFlagsEv && Date.now() < deadline) {
      const ev = await sse.nextEvent(500);
      if (ev.event === 'flags' && ev.data?.updates?.length >= 6) sawFlagsEv = true;
    }
    assert.equal(sawFlagsEv, true, 'live SSE flags event must reach open pages when earlier strokes get flagged');
    sse.close();

    // Every zoom level from z=-6 to z=2 carries f=1 on every returned stroke of the word (and z=-6 hidden echoes mark nsfwOnly)
    for (const [z, tx, ty] of [[-6, 0, 0], [-2, 0, 0], [0, 0, 0], [2, 0, 0]]) {
      const t = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/${z}/${tx}/${ty}`);
      assert.equal(t.status, 200);
      for (const s of t.json.strokes) {
        if (postedIds.includes(s.id)) {
          assert.equal(s.f, 1, `flagged stroke ${s.id} must still carry f=1 at z=${z}`);
        }
      }
      if (z === -6 && t.json.echoes.length > 0) {
        assert.ok(t.json.echoes.every((e) => e.nsfwOnly === true && e.safeCount === 0), 'NSFW-only hidden echoes must not leak glints/counts');
      }
    }

    // Drawing a small harmless mark right beside a flagged drawing must NEVER un-hide any stroke of it
    const nearbyPost = await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, {
      body: mkPoly([[296, 120], [302, 160]]),
    });
    assert.equal(nearbyPost.status, 201);
    const tileNear = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`);
    for (const s of tileNear.json.strokes) {
      if (postedIds.includes(s.id)) {
        assert.equal(s.f, 1, `nearby stroke must not un-hide flagged stroke ${s.id}`);
      }
    }

    // Flagged review API agrees 100% with server Safe Mode
    const report1 = await reqJson(port, 'GET', `/master/api/canvases/${cid}/flagged`, { cookie });
    assert.equal(report1.status, 200);
    assert.equal(report1.json.totalCount, 1);
    assert.equal(report1.json.items[0].strokeCount, postedIds.length);

    // Moderator/Master "Mark Safe" sticks permanently even when a nearby stroke triggers re-detection!
    const safeRes = await reqJson(port, 'POST', '/master/api/strokes/mark-safe', {
      body: { canvasId: cid, ids: postedIds },
      cookie,
      headers: { Origin: origin },
    });
    assert.equal(safeRes.status, 200);
    assert.equal(safeRes.json.safeIds.length, postedIds.length);

    // Post another stroke right next to the word -> triggers evaluateNeighborhood -> override MUST stick!
    await reqJson(port, 'POST', `/api/canvases/${cid}/strokes`, { body: mkPoly([[310, 110], [315, 165]]) });
    const tileAfter = await reqJson(port, 'GET', `/api/canvases/${cid}/tiles/0/0/0`);
    for (const s of tileAfter.json.strokes) {
      if (postedIds.includes(s.id)) {
        assert.equal(s.f, undefined, `marked-safe stroke ${s.id} must remain unflagged after re-detection`);
      }
    }
    const report2 = await reqJson(port, 'GET', `/master/api/canvases/${cid}/flagged`, { cookie });
    assert.equal(report2.json.totalCount, 0);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('moderator login cannot reset master login lockout, and /mod is disabled when MASTER_PASSWORD is empty', async () => {
  // 1) /mod/* returns 404 when MASTER_PASSWORD is empty
  const dirOff = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-modoff-'));
  const appOff = createApp({ env: { MASTER_PASSWORD: '' }, dataDir: dirOff });
  const { port: portOff } = await appOff.listen(0, '127.0.0.1');
  try {
    assert.equal((await reqJson(portOff, 'GET', '/mod/login')).status, 404);
    assert.equal((await reqJson(portOff, 'GET', '/mod/matrix.js')).status, 404);
    assert.equal((await reqJson(portOff, 'POST', '/mod/login', { body: { username: 'a', password: 'b' } })).status, 404);
  } finally {
    await appOff.close();
    fs.rmSync(dirOff, { recursive: true, force: true });
  }

  // 2) 4 wrong /master/login tries + 1 valid /mod/login + 1 wrong /master/login MUST still trigger 429 on master!
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-lockiso-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'master-secret-xyz' }, dataDir: dir });
  const { port } = await app.listen(0, '127.0.0.1');
  try {
    const origin = `http://127.0.0.1:${port}`;
    const mLogin = await reqJson(port, 'POST', '/master/login', {
      body: { password: 'master-secret-xyz' },
      headers: { Origin: origin },
    });
    assert.equal(mLogin.status, 200);
    const mCookie = extractCookie(mLogin.headers, 'master');
    const inv = await reqJson(port, 'POST', '/master/api/moderators/invite', {
      body: { label: 'locktest' },
      cookie: mCookie,
      headers: { Origin: origin },
    });
    assert.equal(inv.status, 201);
    const accept = await reqJson(port, 'POST', inv.json.invitePath, {
      body: { username: 'modlock', password: 'modpassword123', confirm: 'modpassword123' },
      headers: { Origin: origin },
    });
    assert.equal(accept.status, 201);

    // 4 wrong master guesses
    for (let i = 0; i < 4; i++) {
      const r = await reqJson(port, 'POST', '/master/login', {
        body: { password: `wrong-${i}` },
        headers: { Origin: origin },
      });
      assert.equal(r.status, 401);
    }
    // Valid moderator login from the same IP must NOT clear master failure counter
    const okMod = await reqJson(port, 'POST', '/mod/login', {
      body: { username: 'modlock', password: 'modpassword123' },
      headers: { Origin: origin },
    });
    assert.equal(okMod.status, 200);

    // 5th wrong master guess fails, 6th MUST be locked out with 429!
    const fifth = await reqJson(port, 'POST', '/master/login', {
      body: { password: 'wrong-5' },
      headers: { Origin: origin },
    });
    assert.equal(fifth.status, 401);
    const sixth = await reqJson(port, 'POST', '/master/login', {
      body: { password: 'wrong-6' },
      headers: { Origin: origin },
    });
    assert.equal(sixth.status, 429, 'moderator sign-in must not reset master login lockout');
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a stroke sent twice with the same key is saved once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-repeat-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir });
  const addr = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const { canvas } = await (await fetch(`${base}/api/state`)).json();
    const cid = canvas ? canvas.id : Number(app.dbCtx.db.prepare(`INSERT INTO canvases (title, state, started_at, max_bytes) VALUES ('T', 'open', ?, 1000000)`).run(Date.now()).lastInsertRowid);
    const send = (key, cookie) => fetch(`${base}/api/canvases/${cid}/strokes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify({
        key, brush: 'pen', color: '#18181b', opacity: 1, width: 6, seed: 1, ox: 0, oy: 0, q: 0.125,
        pts: toBase64(encodePoints([{ x: 0, y: 0, p: 0.5 }, { x: 30, y: 20, p: 0.5 }], 0, 0, 0.125)),
      }),
    });
    const first = await send('abc-123456');
    assert.equal(first.status, 201);
    const cookie = first.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const a = await first.json();
    const again = await (await send('abc-123456', cookie)).json();
    assert.equal(again.stroke.id, a.stroke.id);
    const other = await (await send('abc-999999', cookie)).json();
    assert.notEqual(other.stroke.id, a.stroke.id);
    assert.equal(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM strokes').get().n, 2);
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
