import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../server.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

function makeStroke(x0, y0, x1, y1, extra = {}) {
  const q = 0.125;
  const pts = [{ x: x0, y: y0, p: 0.5 }, { x: x1, y: y1, p: 0.5 }];
  return {
    brush: 'pen',
    color: '#18181b',
    opacity: 1,
    width: 5,
    seed: 11,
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
    dropSidOnly() { delete cookies.sid; },
    getCookies() { return { ...cookies }; },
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

test('anonymous stats (ink over time + live unique painters), repeat-session linking, and gallery contributors with multi-artist grouping', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-stats-'));
  let now = 1_700_000_000_000;
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir, now: () => now });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${port}`;
    const master = makeClient(port);
    const mod = makeClient(port);
    const artistA = makeClient(port);
    const artistB = makeClient(port);

    // Master login, start canvas, appoint moderator
    assert.equal((await master.req('POST', '/master/login', { body: { password: 'strong-master-pass-123' }, headers: { origin } })).status, 200);
    const start = await master.req('POST', '/master/api/canvases', { body: { title: 'Collab Galaxy' }, headers: { origin } });
    assert.equal(start.status, 201);
    const rootId = start.json.canvas.id;

    const inv = await master.req('POST', '/master/api/moderators/invite', { body: { label: 'StatsMod' }, headers: { origin } });
    assert.equal((await mod.req('POST', inv.json.invitePath, { body: { username: 'statsmod', password: 'mod-password-123', confirm: 'mod-password-123' }, headers: { origin } })).status, 201);

    // Artist A draws a sketch at (100, 100) and then returns in a NEW session (sid cleared, pid retained!)
    assert.equal((await artistA.req('GET', '/api/state')).status, 200);
    assert.ok(artistA.getCookies().pid, 'anonymous persistent pid cookie must be issued');
    assert.equal((await artistA.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(100, 100, 160, 100) })).status, 201);

    // Artist B collaborates directly on top of Artist A's drawing at (120, 95) -> grouped together!
    assert.equal((await artistB.req('GET', '/api/state')).status, 200);
    assert.equal((await artistB.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(120, 95, 150, 130) })).status, 201);

    // Artist A comes back later with a brand-new sid (repeat session!) and draws a solo piece on cube-2
    now += 40 * 60 * 1000;
    artistA.dropSidOnly();
    assert.equal((await artistA.req('POST', `/api/canvases/${rootId}/strokes`, { body: makeStroke(1000, 1000, 1060, 1020, { face: 'cube-2' }) })).status, 201);

    // Connect an SSE stream to verify live unique painter counting
    const sseReq = http.get(`http://127.0.0.1:${port}/api/events?canvas=${rootId}`);
    await new Promise((r) => setTimeout(r, 80));

    try {
      // Moderator accesses /mod/api/stats (and Master accesses /master/api/stats)
      const modStats = await mod.req('GET', `/mod/api/stats?canvasId=${rootId}&range=canvas`);
      assert.equal(modStats.status, 200);
      assert.equal(modStats.json.canvasUniquePainters, 2, 'Artist A repeat session must NOT double-count unique painters');
      assert.equal(modStats.json.canvasReturningPainters, 1, 'Artist A repeat session counted anonymously as returning');
      assert.ok(modStats.json.livePainters >= 1);
      assert.ok(modStats.json.totalInk > 0);
      assert.equal(modStats.json.inkOverTime.length, 28);
      assert.ok(modStats.json.faces.length === 2);

      // Strict anonymity check: never leak IP, session_id, or painter_key
      const rawStats = modStats.text;
      assert.equal(/127\.0\.0\.1|session_id|ip_key|painter_key/i.test(rawStats), false);

      // Signed-out user cannot read /mod/api/stats
      assert.equal((await artistA.req('GET', '/mod/api/stats')).status, 404);

      // Public gallery contributors endpoint groups Artist A + Artist B into a collaborative drawing!
      const contrib = await artistA.req('GET', `/api/canvases/${rootId}/contributors?safe=1`);
      assert.equal(contrib.status, 200);
      assert.equal(contrib.json.totalArtists, 2);
      assert.equal(contrib.json.returningArtists, 1);
      assert.deepEqual(contrib.json.artists.map((a) => a.label), ['Artist 1', 'Artist 2']);
      assert.equal(contrib.json.collaborativeDrawings, 1);

      const collabDrawing = contrib.json.drawings.find((d) => d.isCollaborative);
      assert.ok(collabDrawing, 'must identify collaborative drawing');
      assert.deepEqual(collabDrawing.contributors.map((c) => c.label).sort(), ['Artist 1', 'Artist 2']);

      const faceDrawing = contrib.json.drawings.find((d) => d.face === 'cube-2');
      assert.ok(faceDrawing, 'must include drawing on 3D face cube-2');
      assert.equal(faceDrawing.contributors.length, 1);
      assert.equal(faceDrawing.contributors[0].label, 'Artist 1');
      assert.match(faceDrawing.linkQuery, /^\?s=cube&f=2&/);

      // Strict anonymity check on public contributors payload
      assert.equal(/127\.0\.0\.1|session_id|ip_key|painter_key/i.test(contrib.text), false);
    } finally {
      sseReq.destroy();
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
