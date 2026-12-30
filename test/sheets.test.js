import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { parseConfig } from '../src/config.js';
import { startCanvas, closeCanvas, checkScheduledClose } from '../src/canvases.js';
import { addStroke, undoStroke, removeStrokes, restoreStrokes, countBySessionOf, queryTile } from '../src/strokes.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { createApp } from '../server.js';

function makeStrokePayload(x0 = 0, y0 = 0, x1 = 40, y1 = 10, extra = {}) {
  const q = 0.125;
  const pts = [{ x: x0, y: y0, p: 0.5 }, { x: x1, y: y1, p: 0.5 }];
  const bytes = encodePoints(pts, x0, y0, q);
  return {
    brush: 'pen',
    color: '#111111',
    opacity: 1,
    width: 4,
    seed: 7,
    ox: x0,
    oy: y0,
    q,
    pts: toBase64(bytes),
    ...extra,
  };
}

function makeHttpClient(port) {
  let cookies = {};
  const base = `http://127.0.0.1:${port}`;
  function mergeCookies(setCookies) {
    for (const sc of setCookies || []) {
      const part = sc.split(';')[0];
      const eq = part.indexOf('=');
      if (eq > 0) {
        const k = part.slice(0, eq).trim();
        const v = part.slice(eq + 1).trim();
        if (v === '') delete cookies[k];
        else cookies[k] = v;
      }
    }
  }
  function cookieHeader() {
    return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }
  return {
    clearCookies() { cookies = {}; },
    async req(method, urlPath, { body, headers = {} } = {}) {
      const hdrs = { ...headers };
      const ck = cookieHeader();
      if (ck) hdrs.cookie = ck;
      let payload;
      if (body !== undefined) {
        payload = typeof body === 'string' ? body : JSON.stringify(body);
        if (!hdrs['content-type']) hdrs['content-type'] = 'application/json';
      }
      const res = await fetch(`${base}${urlPath}`, { method, headers: hdrs, body: payload, redirect: 'manual' });
      const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      mergeCookies(sc);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, headers: res.headers, text, json };
    },
  };
}

function openSse(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      const events = [];
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let ev = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (data) {
            try { events.push({ event: ev, data: JSON.parse(data) }); } catch { /* ignore */ }
          }
        }
      });
      resolve({
        events,
        close() { req.destroy(); },
        async waitFor(pred, ms = 1500) {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            const found = events.find(pred);
            if (found) return found;
            await new Promise((r) => setTimeout(r, 15));
          }
          return null;
        },
      });
    });
    req.on('error', reject);
  });
}

test('3D sheets DB migration backs up pre-3D database first, migrates once, and is idempotent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-mig-'));
  try {
    const dbPath = path.join(dir, 'canvas.db');
    // Build a genuine legacy pre-3D database (no parent_id, face, total_bytes, total_strokes)
    const oldDb = new DatabaseSync(dbPath);
    oldDb.exec(`
      CREATE TABLE canvases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
        started_at INTEGER NOT NULL,
        closes_at INTEGER,
        closed_at INTEGER,
        close_reason TEXT,
        max_bytes INTEGER NOT NULL,
        bytes INTEGER NOT NULL DEFAULT 0,
        stroke_count INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX idx_canvases_one_open ON canvases(state) WHERE state = 'open';
      INSERT INTO canvases (title, state, started_at, max_bytes, bytes, stroke_count, rev)
      VALUES ('Legacy Open', 'open', 1000, 100000, 2500, 12, 3);
    `);
    oldDb.close();

    // First open: must back up to data/backups/pre-3d-... and migrate in one transaction
    const ctx1 = openDb(dir);
    const backupsDir = path.join(dir, 'backups');
    const backups1 = fs.readdirSync(backupsDir);
    assert.equal(backups1.length, 1);
    assert.match(backups1[0], /^pre-3d-.*canvas\.db$/);

    // Verify backup is a valid SQLite copy of the pre-migration schema
    const bdb = new DatabaseSync(path.join(backupsDir, backups1[0]));
    const bCols = new Set(bdb.prepare('PRAGMA table_info(canvases)').all().map((c) => c.name));
    assert.equal(bCols.has('parent_id'), false);
    assert.equal(bdb.prepare('SELECT bytes FROM canvases WHERE id = 1').get().bytes, 2500);
    bdb.close();

    // Migrated row has total_bytes & total_strokes seeded from bytes & stroke_count
    const root1 = ctx1.stmts.getCanvasById.get(1);
    assert.equal(root1.total_bytes, 2500);
    assert.equal(root1.total_strokes, 12);
    assert.equal(root1.parent_id, null);
    assert.equal(root1.face, null);

    // Adding a stroke on a child face must succeed under rebuilt idx_canvases_one_open
    const cfg = parseConfig({ MASTER_PASSWORD: 'test-password-123' }, { dataDir: dir });
    const addRes = addStroke(ctx1, {
      canvasId: 1,
      sessionId: 's1',
      ipKey: '1.1.1.1',
      isMaster: true,
      payload: makeStrokePayload(0, 0, 20, 0, { face: 'cube-2' }),
      nowMs: 2000,
      config: cfg,
    });
    assert.equal(addRes.ok, true);
    assert.ok(addRes.canvasId !== 1);
    const rootAfter = ctx1.stmts.getCanvasById.get(1);
    assert.ok(rootAfter.total_bytes > 2500);
    assert.equal(rootAfter.total_strokes, 13);
    ctx1.close();

    // Re-open: must be idempotent (no second backup, totals NOT reset to root.bytes!)
    const ctx2 = openDb(dir);
    assert.equal(fs.readdirSync(backupsDir).length, 1);
    const rootAgain = ctx2.stmts.getCanvasById.get(1);
    assert.equal(rootAgain.total_bytes, rootAfter.total_bytes);
    assert.equal(rootAgain.total_strokes, 13);
    ctx2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Verify migration refuses to proceed if backup fails (backups path blocked by a regular file)
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-mig-fail-'));
  try {
    const dbPath = path.join(badDir, 'canvas.db');
    const oldDb = new DatabaseSync(dbPath);
    oldDb.exec(`
      CREATE TABLE canvases (
        id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, state TEXT NOT NULL,
        started_at INTEGER NOT NULL, closes_at INTEGER, closed_at INTEGER, close_reason TEXT,
        max_bytes INTEGER NOT NULL, bytes INTEGER NOT NULL DEFAULT 0,
        stroke_count INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL DEFAULT 0
      );
    `);
    oldDb.close();
    fs.writeFileSync(path.join(badDir, 'backups'), 'blocker');
    assert.throws(() => openDb(badDir), /backup failed/i);
  } finally {
    fs.rmSync(badDir, { recursive: true, force: true });
  }
});

test('server sheets enforce lazy creation, totals, closing, cross-face spammer removal, and zero spatial thrash', () => {
  let now = 10_000;
  const cfg = parseConfig({ MASTER_PASSWORD: 'test-password-123' }, { canvasMaxBytes: 1200 });
  const dbCtx = openDb(':memory:');
  try {
    const { canvas: root } = startCanvas(dbCtx, { title: 'Solid World', closesAt: now + 60_000 }, now, cfg);
    assert.equal(root.sheets.length, 0);

    // Bad face keys rejected with 400 and create zero child sheets
    for (const bad of ['cube-0', 'cube-6', 'cube-01', '__proto__', 'a'.repeat(300), 123]) {
      const r = addStroke(dbCtx, {
        canvasId: root.id, sessionId: 's1', ipKey: '1.1.1.1', isMaster: false,
        payload: makeStrokePayload(0, 0, 20, 0, { face: bad }), nowMs: now, config: cfg,
      });
      assert.equal(r.ok, false);
      assert.equal(r.status, 400);
    }
    assert.equal(dbCtx.stmts.listChildSheets.all(root.id).length, 0);

    // Draw on Origin (face 0), cube-1, and icosahedron-5; two strokes on cube-1 create only 1 sheet
    const s0 = addStroke(dbCtx, {
      canvasId: root.id, sessionId: 'spammer', ipKey: '1.1.1.1', isMaster: false,
      payload: makeStrokePayload(0, 0, 40, 0), nowMs: now, config: cfg,
    });
    const s1a = addStroke(dbCtx, {
      canvasId: root.id, sessionId: 'spammer', ipKey: '1.1.1.1', isMaster: false,
      payload: makeStrokePayload(10, 10, 50, 10, { face: 'cube-1' }), nowMs: now + 100, config: cfg,
    });
    const s1b = addStroke(dbCtx, {
      canvasId: root.id, sessionId: 'other', ipKey: '2.2.2.2', isMaster: false,
      payload: makeStrokePayload(20, 20, 60, 20, { face: 'cube-1' }), nowMs: now + 200, config: cfg,
    });
    const s2 = addStroke(dbCtx, {
      canvasId: root.id, sessionId: 'spammer', ipKey: '1.1.1.1', isMaster: false,
      payload: makeStrokePayload(30, 30, 70, 30, { face: 'icosahedron-5' }), nowMs: now + 300, config: cfg,
    });
    assert.equal(s0.ok && s1a.ok && s1b.ok && s2.ok, true);
    assert.equal(s0.canvasId, root.id);
    assert.equal(s1a.canvasId, s1b.canvasId);
    assert.notEqual(s1a.canvasId, root.id);
    assert.notEqual(s2.canvasId, s1a.canvasId);
    assert.equal(dbCtx.stmts.listChildSheets.all(root.id).length, 2);

    // Drawing directly to a child sheet id returns 404
    const childPost = addStroke(dbCtx, {
      canvasId: s1a.canvasId, sessionId: 'other', ipKey: '2.2.2.2', isMaster: true,
      payload: makeStrokePayload(0, 0, 10, 10), nowMs: now + 350, config: cfg,
    });
    assert.equal(childPost.ok, false);
    assert.equal(childPost.status, 404);

    // Root totals track all sheets across add, undo, remove, restore
    assert.equal(s2.canvas.strokeCount, 4);
    const bytesAll4 = s2.canvas.bytes;
    assert.ok(bytesAll4 > 0);

    // Undo on child face decrements both sheet and root totals
    const u1 = undoStroke(dbCtx, {
      strokeId: s1b.stroke.id, sessionId: 'other', isMaster: false, nowMs: now + 400, limits: cfg.limits,
    });
    assert.equal(u1.ok, true);
    assert.equal(u1.canvasId, s1a.canvasId);
    assert.equal(u1.face, 'cube-1');
    assert.equal(u1.canvas.strokeCount, 3);
    assert.ok(u1.canvas.bytes < bytesAll4);

    // Spammer count and bySessionOf removal span ALL sheets of the root (Trap #4)
    assert.equal(countBySessionOf(dbCtx, root.id, s0.stroke.id), 3);
    const remAll = removeStrokes(dbCtx, {
      canvasId: root.id, bySessionOf: s0.stroke.id, nowMs: now + 500, limits: cfg.limits,
    });
    assert.equal(remAll.removed.length, 3);
    assert.equal(remAll.canvases[0].strokeCount, 0);
    assert.equal(remAll.canvases[0].bytes, 0);

    // Restore brings back strokes across all 3 sheets and restores root totals
    const restAll = restoreStrokes(dbCtx, {
      ids: remAll.removed.map((r) => r.id), nowMs: now + 600, limits: cfg.limits,
    });
    assert.equal(restAll.restored.length, 3);
    assert.equal(restAll.canvases[0].strokeCount, 3);

    // Spatial index Trap #1 & #2: no rebuild of Origin caused by strokes on 10 other icosahedron faces!
    queryTile(dbCtx, root.id, 0, 0, 0, cfg.limits);
    const originBuildsBefore = dbCtx.spatial.getStats().buildsFor(root.id);
    assert.equal(originBuildsBefore, 1);

    const icoIds = [];
    for (let f = 1; f <= 10; f++) {
      const r = addStroke(dbCtx, {
        canvasId: root.id, sessionId: `u${f}`, ipKey: '3.3.3.3', isMaster: true,
        payload: makeStrokePayload(f * 5, 0, f * 5 + 25, 10, { face: `icosahedron-${f}` }),
        nowMs: now + 700 + f, config: cfg,
      });
      assert.equal(r.ok, true);
      icoIds.push(r.canvasId);
      queryTile(dbCtx, r.canvasId, 0, 0, 0, cfg.limits);
    }
    // Query Origin and all 10 icosahedron faces again: zero thrashing / zero extra rebuilds!
    queryTile(dbCtx, root.id, 0, 0, 0, cfg.limits);
    assert.equal(dbCtx.spatial.getStats().buildsFor(root.id), originBuildsBefore);
    for (const sid of icoIds) {
      assert.equal(dbCtx.spatial.getStats().buildsFor(sid), 1);
      queryTile(dbCtx, sid, 0, 0, 0, cfg.limits);
      assert.equal(dbCtx.spatial.getStats().buildsFor(sid), 1);
    }

    // Scheduled close closes root + all child sheets in one statement
    const closedSched = checkScheduledClose(dbCtx, now + 65_000, cfg.limits);
    assert.ok(closedSched);
    assert.equal(closedSched.state, 'closed');
    assert.equal(closedSched.closeReason, 'scheduled');
    for (const ch of dbCtx.stmts.listChildSheets.all(root.id)) {
      assert.equal(ch.state, 'closed');
      assert.equal(ch.close_reason, 'scheduled');
    }

    // Refused stroke on closed canvas creates ZERO new child sheets
    const beforeChildren = dbCtx.stmts.listChildSheets.all(root.id).length;
    const refusedClosed = addStroke(dbCtx, {
      canvasId: root.id, sessionId: 'x', ipKey: '4.4.4.4', isMaster: true,
      payload: makeStrokePayload(0, 0, 20, 0, { face: 'tetrahedron-2' }),
      nowMs: now + 80_000, config: cfg,
    });
    assert.equal(refusedClosed.ok, false);
    assert.equal(refusedClosed.status, 409);
    assert.equal(dbCtx.stmts.listChildSheets.all(root.id).length, beforeChildren);

    // Fill-limit close across faces + master close across faces
    const smallCfg = parseConfig({ MASTER_PASSWORD: 'test-password-123' }, { canvasMaxBytes: 120 });
    const { canvas: root2 } = startCanvas(dbCtx, { title: 'Tiny Cube' }, now + 90_000, smallCfg);
    const ok1 = addStroke(dbCtx, {
      canvasId: root2.id, sessionId: 'a', ipKey: '5.5.5.5', isMaster: true,
      payload: makeStrokePayload(0, 0, 20, 0, { face: 'cube-3' }),
      nowMs: now + 90_100, config: smallCfg,
    });
    assert.equal(ok1.ok, true);
    let fullHit = null;
    for (let i = 0; i < 10; i++) {
      const r = addStroke(dbCtx, {
        canvasId: root2.id, sessionId: 'a', ipKey: '5.5.5.5', isMaster: true,
        payload: makeStrokePayload(i * 10, 0, i * 10 + 30, 15, { face: 'cube-4' }),
        nowMs: now + 90_200 + i, config: smallCfg,
      });
      if (!r.ok && r.reason === 'full') { fullHit = r; break; }
    }
    assert.ok(fullHit && fullHit.closedCanvas);
    for (const ch of dbCtx.stmts.listChildSheets.all(root2.id)) {
      assert.equal(ch.state, 'closed');
      assert.equal(ch.close_reason, 'full');
    }

    // Master close closes root + children
    const { canvas: root3 } = startCanvas(dbCtx, { title: 'Master Close Test' }, now + 100_000, cfg);
    const c3 = addStroke(dbCtx, {
      canvasId: root3.id, sessionId: 'a', ipKey: '5.5.5.5', isMaster: true,
      payload: makeStrokePayload(0, 0, 20, 0, { face: 'dodecahedron-7' }),
      nowMs: now + 100_100, config: cfg,
    });
    assert.equal(c3.ok, true);
    closeCanvas(dbCtx, root3.id, 'master', now + 100_200, cfg.limits);
    assert.equal(dbCtx.stmts.getCanvasById.get(c3.canvasId).state, 'closed');
  } finally {
    dbCtx.close();
  }
});

test('HTTP API: child 404s, SSE sheet/stroke/flags routing, per-sheet Safe Mode, flagged face links, and origin checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-sheets-http-'));
  const app = createApp({ env: { MASTER_PASSWORD: 'strong-master-pass-123' }, dataDir: dir });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const origin = `http://127.0.0.1:${port}`;
    const admin = makeHttpClient(port);
    const visitor = makeHttpClient(port);

    // Master login and start canvas
    const loginRes = await admin.req('POST', '/master/login', {
      body: { password: 'strong-master-pass-123' },
      headers: { origin },
    });
    assert.equal(loginRes.status, 200);
    const startRes = await admin.req('POST', '/master/api/canvases', {
      body: { title: '3D Live' },
      headers: { origin },
    });
    assert.equal(startRes.status, 201);
    const rootId = startRes.json.canvas.id;

    // Subscribe to single SSE stream on rootId
    const sse = await openSse(port, `/api/events?canvas=${rootId}`);
    try {
      // Concurrent first strokes on cube-3 produce exactly ONE child sheet
      const [p1, p2] = await Promise.all([
        visitor.req('POST', `/api/canvases/${rootId}/strokes`, {
          body: makeStrokePayload(0, 0, 50, 0, { face: 'cube-3' }),
        }),
        visitor.req('POST', `/api/canvases/${rootId}/strokes`, {
          body: makeStrokePayload(0, 30, 50, 30, { face: 'cube-3' }),
        }),
      ]);
      assert.equal(p1.status, 201);
      assert.equal(p2.status, 201);
      assert.equal(p1.json.canvasId, p2.json.canvasId);
      const sheetId = p1.json.canvasId;
      assert.notEqual(sheetId, rootId);

      // SSE received sheet event + stroke event carrying sheet canvasId
      const sheetEv = await sse.waitFor((e) => e.event === 'sheet' && e.data.face === 'cube-3');
      assert.ok(sheetEv);
      assert.equal(sheetEv.data.id, sheetId);
      const strokeEv = await sse.waitFor((e) => e.event === 'stroke' && e.data.canvasId === sheetId);
      assert.ok(strokeEv);

      // Child id on /api/canvases/:id or POST strokes gives 404; tile endpoint gives 200
      assert.equal((await visitor.req('GET', `/api/canvases/${sheetId}`)).status, 404);
      assert.equal((await visitor.req('POST', `/api/canvases/${sheetId}/strokes`, { body: makeStrokePayload() })).status, 404);
      const tileRes = await visitor.req('GET', `/api/canvases/${sheetId}/tiles/0/0/0`);
      assert.equal(tileRes.status, 200);
      assert.equal(tileRes.json.strokes.length, 2);

      // /api/state and /api/canvases/:rootId expose sheets and cross-sheet timeRange
      const stateRes = await visitor.req('GET', '/api/state');
      assert.equal(stateRes.status, 200);
      assert.equal(stateRes.json.canvas.sheets.length, 1);
      assert.equal(stateRes.json.canvas.sheets[0].face, 'cube-3');
      assert.equal(stateRes.json.canvas.sheets[0].id, sheetId);
      const detailRes = await visitor.req('GET', `/api/canvases/${rootId}`);
      assert.equal(detailRes.status, 200);
      assert.ok(detailRes.json.canvas.timeRange && detailRes.json.canvas.timeRange.minAt > 0);

      // Lists never show child sheets
      const ovRes = await admin.req('GET', '/master/api/overview');
      assert.equal(ovRes.json.canvases.length, 1);
      assert.equal(ovRes.json.canvases[0].id, rootId);

      // Draw a hate symbol (swastika) on cube-4 -> flagged on cube-4 sheetId, live flags SSE carries sheetId
      const swaStrokes = [
        [[100, 100], [100, 200]],
        [[50, 150], [150, 150]],
        [[100, 100], [150, 100]],
        [[150, 150], [150, 200]],
        [[100, 200], [50, 200]],
        [[50, 150], [50, 100]],
      ];
      let swaSheetId = null;
      const swaIds = [];
      for (const pts of swaStrokes) {
        const mapped = pts.map(([x, y]) => ({ x, y, p: 0.5 }));
        const q = 0.125;
        const ox = mapped[0].x;
        const oy = mapped[0].y;
        const r = await admin.req('POST', `/api/canvases/${rootId}/strokes`, {
          body: { brush: 'pen', color: '#111111', opacity: 1, width: 6, seed: 3, ox, oy, q, pts: toBase64(encodePoints(mapped, ox, oy, q)), face: 'cube-4' },
          headers: { origin },
        });
        assert.equal(r.status, 201);
        swaSheetId = r.json.canvasId;
        swaIds.push(r.json.stroke.id);
      }
      const flagEv = await sse.waitFor((e) => e.event === 'flags' && e.data.canvasId === swaSheetId);
      assert.ok(flagEv, 'flags SSE must emit with sheet canvasId on root stream');

      // Flagged API scans per sheet and merges, with face & linkQuery (?s=cube&f=4...)
      const flaggedRes = await admin.req('GET', `/master/api/canvases/${rootId}/flagged`);
      assert.equal(flaggedRes.status, 200);
      assert.ok(flaggedRes.json.items.length >= 1);
      const item = flaggedRes.json.items.find((it) => it.face === 'cube-4');
      assert.ok(item, 'flagged panel includes child face entry');
      assert.equal(item.canvasId, swaSheetId);
      assert.match(item.linkQuery, /^\?s=cube&f=4&/);

      // Mark safe works with rootId and broadcasts flags with sheetId
      const safeRes = await admin.req('POST', '/master/api/strokes/mark-safe', {
        body: { canvasId: rootId, ids: swaIds },
        headers: { origin },
      });
      assert.equal(safeRes.status, 200);
      const flaggedAfter = await admin.req('GET', `/master/api/canvases/${rootId}/flagged`);
      assert.equal(flaggedAfter.json.items.length, 0);

      // Foreign-origin & signed-out writes still refused
      const foreignRes = await admin.req('POST', '/master/api/canvases', {
        body: { title: 'Evil' },
        headers: { origin: 'https://evil.example' },
      });
      assert.equal(foreignRes.status, 403);
      const signedOut = await visitor.req('POST', '/master/api/strokes/remove', {
        body: { ids: swaIds },
        headers: { origin },
      });
      assert.equal(signedOut.status, 404);
    } finally {
      sse.close();
    }
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
