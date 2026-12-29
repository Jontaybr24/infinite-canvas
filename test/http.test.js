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

    // Login page served without inline scripts and with same-origin Referrer-Policy
    // (no-referrer causes browsers to send Origin: null on HTML form POSTs)
    const loginPage = await reqJson(port, 'GET', '/admin/login');
    assert.equal(loginPage.status, 200);
    assert.equal(loginPage.headers['referrer-policy'], 'same-origin');
    assert.equal(/<script/i.test(loginPage.text), false);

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
