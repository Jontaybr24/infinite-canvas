import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseConfig, LIMITS } from '../src/config.js';
import { openDb } from '../src/db.js';
import {
  startCanvas,
  closeCanvas,
  updateCanvas,
  checkScheduledClose,
  getOpenCanvas,
} from '../src/canvases.js';
import {
  addStroke,
  queryTile,
  undoStroke,
  removeStrokes,
  restoreStrokes,
  countBySessionOf,
} from '../src/strokes.js';
import { createRateLimiter, getBudgetSnapshot } from '../src/budget.js';
import { createSpatialManager } from '../src/spatial-index.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

function makeStrokePayload({ x0 = 0, y0 = 0, x1 = 10, y1 = 0, width = 6, q = 0.125, brush = 'pen', startedAt } = {}) {
  const pts = x0 === x1 && y0 === y1
    ? [{ x: x0, y: y0, p: 0.5 }]
    : [{ x: x0, y: y0, p: 0.5 }, { x: x1, y: y1, p: 0.5 }];
  const out = {
    brush,
    color: '#111111',
    opacity: 1,
    width,
    seed: 123,
    ox: x0,
    oy: y0,
    q,
    pts: toBase64(encodePoints(pts, x0, y0, q)),
  };
  if (startedAt !== undefined) out.startedAt = startedAt;
  return out;
}

function makeTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-core-'));
  const dbCtx = openDb(dir);
  return {
    dir,
    dbCtx,
    cleanup() {
      dbCtx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('config refuses devpass in production and exposes frozen limits', () => {
  assert.ok(Object.isFrozen(LIMITS));
  assert.throws(
    () => parseConfig({ NODE_ENV: 'production', MASTER_PASSWORD: 'devpass' }),
    /devpass/,
  );
  const ok = parseConfig({ NODE_ENV: 'development', MASTER_PASSWORD: 'devpass', PORT: '0' });
  assert.equal(ok.port, 0);
  assert.equal(ok.masterPassword, 'devpass');
});

test('only one open canvas enforced by DB partial unique index and startCanvas closes previous', () => {
  const { dbCtx, cleanup } = makeTempDb();
  try {
    const config = parseConfig({}, { canvasMaxBytes: 100_000 });
    const t0 = 1_700_000_000_000;
    const r1 = startCanvas(dbCtx, { title: 'First' }, t0, config);
    assert.equal(r1.canvas.state, 'open');
    assert.equal(r1.closedCanvas, null);

    // Raw SQL attempt to open a second canvas violates unique index
    assert.throws(() => {
      dbCtx.stmts.insertCanvas.run('Illegal Second', t0 + 1, null, 100_000);
    });

    // startCanvas closes the first and opens the second
    const r2 = startCanvas(dbCtx, { title: 'Second' }, t0 + 1000, config);
    assert.equal(r2.closedCanvas.id, r1.canvas.id);
    assert.equal(r2.closedCanvas.state, 'closed');
    assert.equal(r2.closedCanvas.closeReason, 'master');
    assert.equal(r2.canvas.state, 'open');
    assert.equal(getOpenCanvas(dbCtx).id, r2.canvas.id);
  } finally {
    cleanup();
  }
});

test('ink tank depletion, linear refill, session/IP daily limits, cookie clearing, burst limit', () => {
  const { dbCtx, cleanup } = makeTempDb();
  try {
    const config = parseConfig({}, { canvasMaxBytes: 50_000_000 });
    let now = 1_700_000_000_000;
    const { canvas } = startCanvas(dbCtx, { title: 'Ink Test' }, now, config);
    const rateLimiter = createRateLimiter(config.limits);
    const flood = createRateLimiter(config.limits);
    for (let i = 0; i < 1000; i++) flood.consume(`new-${i}`, 'one-network', 1000);
    assert.ok(flood.size() <= config.limits.RATE_BURST * config.limits.IP_MULTIPLIER + 1, 'requests without cookies do not fill the memory');

    // Burst limit: 10 strokes allowed immediately, 11th returns 429 rate
    for (let i = 0; i < 10; i++) {
      const r = addStroke(dbCtx, {
        canvasId: canvas.id,
        sessionId: 'sess-burst',
        ipKey: 'ip-burst',
        isMaster: false,
        payload: makeStrokePayload({ x1: 1 }),
        nowMs: now,
        config,
        rateLimiter,
      });
      assert.equal(r.ok, true, `stroke ${i} failed: ${JSON.stringify(r)}`);
    }
    const r11 = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-burst',
      ipKey: 'ip-burst',
      isMaster: false,
      payload: makeStrokePayload({ x1: 1 }),
      nowMs: now,
      config,
      rateLimiter,
    });
    assert.equal(r11.ok, false);
    assert.equal(r11.status, 429);
    assert.equal(r11.reason, 'rate');

    // Ink depletion & refill: stroke length 3000 * width 400 + 200 = 1,200,200 ink
    now += 10_000;
    const big1 = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-ink',
      ipKey: 'ip-ink',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 3000, width: 400 }),
      nowMs: now,
      config,
      rateLimiter,
    });
    assert.equal(big1.ok, true);
    // Second big stroke needs 1,200,200 ink but only ~299,800 left -> 429 ink
    const big2 = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-ink',
      ipKey: 'ip-ink',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 3000, width: 400 }),
      nowMs: now + 1000,
      config,
      rateLimiter,
    });
    assert.equal(big2.ok, false);
    assert.equal(big2.status, 429);
    assert.equal(big2.reason, 'ink');
    assert.ok(big2.retryAfter > 0);

    // Advance 40 minutes: refills (40/60)*1,500,000 = 1,000,000 -> total ~1,299,800 -> succeeds!
    const big3 = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-ink',
      ipKey: 'ip-ink',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 3000, width: 400 }),
      nowMs: now + 40 * 60 * 1000,
      config,
      rateLimiter,
    });
    assert.equal(big3.ok, true);

    // Cookie clearing does NOT reset IP ink limit (IP tank = 3x = 4,500,000)
    const ipTime = now + 120 * 60 * 1000; // fresh time
    for (let s = 0; s < 3; s++) {
      const ok = addStroke(dbCtx, {
        canvasId: canvas.id,
        sessionId: `clear-sess-${s}`,
        ipKey: 'shared-ip',
        isMaster: false,
        payload: makeStrokePayload({ x0: 0, x1: 3749, width: 400 }), // ~1,499,800 ink
        nowMs: ipTime,
        config,
        rateLimiter,
      });
      assert.equal(ok.ok, true, `clear session ${s} should succeed`);
    }
    // 4th brand new cookie on same IP is blocked by IP ink tank!
    const blockedByIp = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'clear-sess-brand-new',
      ipKey: 'shared-ip',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 100, width: 400 }),
      nowMs: ipTime,
      config,
      rateLimiter,
    });
    assert.equal(blockedByIp.ok, false);
    assert.equal(blockedByIp.status, 429);
    assert.equal(blockedByIp.reason, 'ink');

    // Session daily stroke limit (600) enforced, and resets next UTC day
    const dayTime = ipTime + 24 * 60 * 60 * 1000;
    const dayStr = new Date(dayTime).toISOString().slice(0, 10);
    dbCtx.stmts.upsertBudget.run('s:sess-day', LIMITS.INK_MAX_SESSION, dayTime, dayStr, 600, 1000);
    const overDayStrokes = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-day',
      ipKey: 'ip-day',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 10 }),
      nowMs: dayTime,
      config,
      rateLimiter,
    });
    assert.equal(overDayStrokes.ok, false);
    assert.equal(overDayStrokes.status, 429);
    assert.equal(overDayStrokes.reason, 'day_strokes');

    // Session daily byte limit (300 KB) enforced
    dbCtx.stmts.upsertBudget.run('s:sess-bytes', LIMITS.INK_MAX_SESSION, dayTime, dayStr, 10, LIMITS.SESSION_DAY_BYTES);
    const overDayBytes = addStroke(dbCtx, {
      canvasId: canvas.id,
      sessionId: 'sess-bytes',
      ipKey: 'ip-bytes',
      isMaster: false,
      payload: makeStrokePayload({ x0: 0, x1: 10 }),
      nowMs: dayTime,
      config,
      rateLimiter,
    });
    assert.equal(overDayBytes.ok, false);
    assert.equal(overDayBytes.status, 429);
    assert.equal(overDayBytes.reason, 'day_bytes');
  } finally {
    cleanup();
  }
});

test('close when full, scheduled close with 5s grace, missed close, no draw/undo after close', () => {
  const { dbCtx, cleanup } = makeTempDb();
  try {
    const sample = makeStrokePayload({ x0: 0, x1: 20 });
    // Determine single stroke size (~56 bytes) and set maxBytes to fit exactly 2 strokes
    const config = parseConfig({}, { canvasMaxBytes: 120 });
    let now = 1_700_000_000_000;
    const { canvas: c1 } = startCanvas(dbCtx, { title: 'Tiny' }, now, config);

    const a1 = addStroke(dbCtx, {
      canvasId: c1.id, sessionId: 's1', ipKey: 'ip1', isMaster: true,
      payload: sample, nowMs: now, config,
    });
    assert.equal(a1.ok, true);
    const a2 = addStroke(dbCtx, {
      canvasId: c1.id, sessionId: 's1', ipKey: 'ip1', isMaster: true,
      payload: sample, nowMs: now, config,
    });
    assert.equal(a2.ok, true);
    // 3rd stroke exceeds max_bytes -> refused (409) and closes canvas!
    const a3 = addStroke(dbCtx, {
      canvasId: c1.id, sessionId: 's1', ipKey: 'ip1', isMaster: true,
      payload: sample, nowMs: now, config,
    });
    assert.equal(a3.ok, false);
    assert.equal(a3.status, 409);
    assert.equal(a3.reason, 'full');
    assert.equal(a3.closedCanvas.state, 'closed');
    assert.equal(a3.closedCanvas.closeReason, 'full');
    assert.ok(a3.closedCanvas.bytes <= 120);

    // Undo after close is refused
    const uAfter = undoStroke(dbCtx, {
      strokeId: a1.stroke.id, sessionId: 's1', nowMs: now + 1000, limits: config.limits,
    });
    assert.equal(uAfter.ok, false);
    assert.equal(uAfter.status, 409);

    // Scheduled close & 5s grace period
    const bigConfig = parseConfig({}, { canvasMaxBytes: 100_000 });
    const closesAt = now + 60_000;
    const { canvas: c2 } = startCanvas(dbCtx, { title: 'Scheduled', closesAt }, now, bigConfig);
    updateCanvas(dbCtx, c2.id, { title: 'Scheduled Renamed' }, now + 1000, bigConfig.limits);

    // Missed close triggers when now >= closesAt
    const closed = checkScheduledClose(dbCtx, closesAt + 2000, bigConfig.limits);
    assert.equal(closed.state, 'closed');
    assert.equal(closed.closeReason, 'scheduled');

    // Stroke started BEFORE closesAt arrives within 5s grace -> accepted!
    const inGrace = addStroke(dbCtx, {
      canvasId: c2.id, sessionId: 's2', ipKey: 'ip2', isMaster: false,
      payload: makeStrokePayload({ startedAt: closesAt - 1000 }),
      nowMs: closesAt + 3000, config: bigConfig,
    });
    assert.equal(inGrace.ok, true);

    // Stroke without startedAt or started after closesAt -> refused!
    const noGrace = addStroke(dbCtx, {
      canvasId: c2.id, sessionId: 's2', ipKey: 'ip2', isMaster: false,
      payload: makeStrokePayload(),
      nowMs: closesAt + 3000, config: bigConfig,
    });
    assert.equal(noGrace.ok, false);
    assert.equal(noGrace.status, 409);

    // After 5s grace -> refused even with old startedAt
    const pastGrace = addStroke(dbCtx, {
      canvasId: c2.id, sessionId: 's2', ipKey: 'ip2', isMaster: false,
      payload: makeStrokePayload({ startedAt: closesAt - 1000 }),
      nowMs: closesAt + 6000, config: bigConfig,
    });
    assert.equal(pastGrace.ok, false);
    assert.equal(pastGrace.status, 409);
  } finally {
    cleanup();
  }
});

test('undo returns canvas bytes and refunds ink; master remove/restore works on open and closed; tile LOD & buried echoes', () => {
  const { dbCtx, cleanup } = makeTempDb();
  try {
    const config = parseConfig({}, { canvasMaxBytes: 100_000 });
    const now = 1_700_000_000_000;
    const { canvas } = startCanvas(dbCtx, { title: 'Mod & LOD' }, now, config);

    // Small stroke (extent ~20) and large stroke (extent ~4000)
    const sSmall = addStroke(dbCtx, {
      canvasId: canvas.id, sessionId: 'vis-a', ipKey: 'ip-a', isMaster: false,
      payload: makeStrokePayload({ x0: 10, y0: 10, x1: 20, y1: 10, width: 2 }),
      nowMs: now, config,
    });
    const sLarge = addStroke(dbCtx, {
      canvasId: canvas.id, sessionId: 'vis-a', ipKey: 'ip-a', isMaster: false,
      payload: makeStrokePayload({ x0: 0, y0: 0, x1: 4000, y1: 0, width: 10 }),
      nowMs: now + 100, config,
    });
    const sOther = addStroke(dbCtx, {
      canvasId: canvas.id, sessionId: 'vis-b', ipKey: 'ip-b', isMaster: false,
      payload: makeStrokePayload({ x0: 5, y0: 5, x1: 15, y1: 5, width: 4 }),
      nowMs: now + 200, config,
    });

    // Tile at z=0 includes all 3 strokes, never leaks session_id/ip_key
    const t0 = queryTile(dbCtx, canvas.id, 0, 0, 0, config.limits);
    assert.equal(t0.strokes.length, 3);
    for (const s of t0.strokes) {
      assert.equal('session_id' in s, false);
      assert.equal('ip_key' in s, false);
    }

    // Tile at z=-6 (1/64 px per unit): small stroke extent ~13 -> 13/64 = 0.2 < 0.5 px (filtered out!),
    // large stroke extent ~4014 -> 62.7 px (included!)
    const tOut = queryTile(dbCtx, canvas.id, -6, 0, 0, config.limits);
    assert.deepEqual(tOut.strokes.map((s) => s.id), [sLarge.stroke.id]);

    // Undo by wrong session fails
    const badUndo = undoStroke(dbCtx, {
      strokeId: sOther.stroke.id, sessionId: 'vis-a', nowMs: now + 500, limits: config.limits,
    });
    assert.equal(badUndo.ok, false);
    assert.equal(badUndo.status, 403);

    // Undo by owner frees canvas bytes AND refunds ink (without double-refunding)
    const inkBefore = getBudgetSnapshot(dbCtx, 'vis-b', 'ip-b', now + 500, false, config.limits).ink;
    const goodUndo = undoStroke(dbCtx, {
      strokeId: sOther.stroke.id, sessionId: 'vis-b', nowMs: now + 500, limits: config.limits,
    });
    assert.equal(goodUndo.ok, true);
    const inkAfter = getBudgetSnapshot(dbCtx, 'vis-b', 'ip-b', now + 500, false, config.limits).ink;
    assert.ok(inkAfter > inkBefore, `expected ink refund: ${inkAfter} > ${inkBefore}`);
    assert.equal(goodUndo.me.ink, inkAfter);
    // Double undo fails and cannot over-refund
    const secondUndo = undoStroke(dbCtx, {
      strokeId: sOther.stroke.id, sessionId: 'vis-b', nowMs: now + 500, limits: config.limits,
    });
    assert.equal(secondUndo.ok, false);
    assert.equal(secondUndo.status, 404);

    // Covering a small zoomed-in stroke with a giant zoomed-out stroke produces a buried depth echo
    const micro = addStroke(dbCtx, {
      canvasId: canvas.id, sessionId: 'vis-a', ipKey: 'ip-a', isMaster: false,
      payload: makeStrokePayload({ x0: 100, y0: 100, x1: 104, y1: 100, width: 0.5, q: 1 / (8 * 8) }),
      nowMs: now + 600, config,
    });
    assert.equal(micro.ok, true);
    const macro = addStroke(dbCtx, {
      canvasId: canvas.id, sessionId: 'vis-a', ipKey: 'ip-a', isMaster: false,
      payload: makeStrokePayload({ x0: 0, y0: 100, x1: 200, y1: 100, width: 80, q: 1 / (8 * 0.25) }),
      nowMs: now + 700, config,
    });
    assert.equal(macro.ok, true);
    const tBuried = queryTile(dbCtx, canvas.id, -2, 0, 0, config.limits);
    assert.ok(tBuried.echoes.length >= 1, 'expected buried echo in covering tile');
    assert.ok(tBuried.echoes.some((e) => e.buried === true && e.targetZ >= 0));
    // At z=-4, micro (extent ~4.8) has extent*2^-4 < 0.5 -> hidden -> tile is NOT complete
    const tZoomedOut = queryTile(dbCtx, canvas.id, -4, 0, 0, config.limits);
    assert.equal(tZoomedOut.complete, false);
    // At z=0, both micro and macro are visible with zero hidden strokes -> tile IS complete
    const tComplete = queryTile(dbCtx, canvas.id, 0, 0, 0, config.limits);
    assert.equal(tComplete.complete, true);
    // At z=1, tile (1, 0, 0) contains macro AND micro, while neighboring tile (1, 0, 0)'s neighbor
    // containing macro (without micro) STILL gets identical global `cover` metadata on macro!
    const tMacroWithMicro = queryTile(dbCtx, canvas.id, 1, 0, 0, config.limits);
    const mHere = tMacroWithMicro.strokes.find((s) => s.id === macro.stroke.id);
    assert.ok(mHere && mHere.cover && mHere.cover.fineZ >= 2, 'covering macro should carry global cover metadata');
    // Remove macro + micro so moderation counts below stay exact
    removeStrokes(dbCtx, { ids: [micro.stroke.id, macro.stroke.id], nowMs: now + 800, limits: config.limits });

    // Close canvas, then test master moderation (bySessionOf + restore) on closed canvas
    closeCanvas(dbCtx, canvas.id, 'master', now + 1000, config.limits);
    assert.equal(countBySessionOf(dbCtx, canvas.id, sSmall.stroke.id), 2);

    const rem = removeStrokes(dbCtx, {
      canvasId: canvas.id, bySessionOf: sSmall.stroke.id, nowMs: now + 2000, limits: config.limits,
    });
    assert.equal(rem.removed.length, 2);
    assert.equal(rem.canvases[0].bytes, 0);
    assert.equal(rem.canvases[0].state, 'closed'); // never reopens!

    const tEmpty = queryTile(dbCtx, canvas.id, 0, 0, 0, config.limits);
    assert.equal(tEmpty.strokes.length, 0);
    assert.ok(tEmpty.rev > t0.rev);

    const rest = restoreStrokes(dbCtx, {
      ids: [sSmall.stroke.id], nowMs: now + 3000, limits: config.limits,
    });
    assert.equal(rest.restored.length, 1);
    const tOne = queryTile(dbCtx, canvas.id, 0, 0, 0, config.limits);
    assert.deepEqual(tOne.strokes.map((s) => s.id), [sSmall.stroke.id]);
    assert.ok(tOne.rev > tEmpty.rev);
  } finally {
    cleanup();
  }
});

test('tiered spatial grid matches SQL tile query on >2048 strokes and preserves macro cover metadata', () => {
  const { dbCtx, cleanup } = makeTempDb();
  try {
    const config = parseConfig({}, { canvasMaxBytes: 50_000_000 });
    const now = 1_700_000_000_000;
    const { canvas } = startCanvas(dbCtx, { title: 'Grid Test' }, now, config);
    dbCtx.spatial = createSpatialManager(dbCtx.db, dbCtx.stmts);

    // Seed 2,400 strokes across multiple scales with distinct extents (avoiding ties)
    const enc = encodePoints([{ x: 0, y: 0, p: 0.5 }, { x: 20, y: 10, p: 0.6 }], 0, 0, 0.125);
    dbCtx.db.exec('BEGIN');
    for (let i = 0; i < 2400; i++) {
      const ox = ((i * 73) % 1600) - 800;
      const oy = ((i * 137) % 1600) - 800;
      const span = 5 + (i % 120) * 0.77 + i * 0.0001;
      const q = i < 200 ? 0.03125 : 0.125;
      const minx = ox;
      const maxx = ox + span;
      const miny = oy;
      const maxy = oy + span * 0.5;
      const r = dbCtx.stmts.insertStroke.run(
        canvas.id, 's-grid', '127.0.0.1', 'pen', '#112233', 1, 4, i, ox, oy, q, enc, span, enc.length + 48, 300, now + i,
      );
      dbCtx.stmts.insertStrokeRt.run(Number(r.lastInsertRowid), minx, maxx, miny, maxy, canvas.id);
    }
    // Add one coarse macro stroke covering fine strokes near (100, 100)
    const mRes = dbCtx.stmts.insertStroke.run(
      canvas.id, 's-grid', '127.0.0.1', 'round', '#000000', 1, 180, 9999, 100, 100, 0.5, enc, 400, enc.length + 48, 300, now + 5000,
    );
    const macroId = Number(mRes.lastInsertRowid);
    dbCtx.stmts.insertStrokeRt.run(macroId, 0, 400, 0, 400, canvas.id);
    dbCtx.db.exec(`UPDATE canvases SET stroke_count = 2401, bytes = ${2401 * 64}, rev = 1 WHERE id = ${canvas.id}`);
    dbCtx.db.exec('COMMIT');

    const gridTile = queryTile(dbCtx, canvas.id, 0, 0, 0, config.limits);
    const sqlTile = queryTile({ ...dbCtx, spatial: null }, canvas.id, 0, 0, 0, config.limits);
    assert.deepEqual(
      gridTile.strokes.map((s) => s.id),
      sqlTile.strokes.map((s) => s.id),
      'tiered spatial grid must return identical strokes to SQL query',
    );
    const macroInTile = gridTile.strokes.find((s) => s.id === macroId);
    assert.ok(macroInTile && macroInTile.cover && macroInTile.cover.fineZ >= 1, 'macro stroke on gridded canvas should detect buried fine strokes');
  } finally {
    cleanup();
  }
});
