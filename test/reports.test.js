import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { computeDrawingStats } from '../src/stats.js';
import { createReports } from '../src/reports.js';
import { createContributorsAnalyzer } from '../src/contributors.js';
import { addStroke, removeStrokes } from '../src/strokes.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

test('dashboard numbers and contributors from the worker thread match the ones added up in place', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-stats-'));
  const nowMs = 1_800_000_000_000;
  const app = createApp({ env: { MASTER_PASSWORD: 'pw' }, dataDir: dir, now: () => nowMs });
  const reader = createReports(app.dbCtx, app.events, app.config.limits, { smallDb: 0 });
  try {
    const { canvas } = startCanvas(app.dbCtx, { title: 'T', closesAt: null }, nowMs, app.config);
    const pts = [{ x: 0, y: 0, p: 0.5 }, { x: 60, y: 20, p: 0.5 }];
    for (let i = 0; i < 12; i++) {
      const res = addStroke(app.dbCtx, {
        canvasId: canvas.id, sessionId: `s${i % 3}`, ipKey: `i${i % 3}`, isMaster: true, nowMs: nowMs - i * 60_000, config: app.config,
        payload: { brush: i % 2 ? 'pen' : 'chalk', color: '#18181b', opacity: 1, width: 4, seed: i, ox: 0, oy: 0, q: 0.125, pts: toBase64(encodePoints(pts, 0, 0, 0.125)) },
      });
      assert.ok(res.ok);
    }
    for (const range of ['24h', '7d', 'canvas']) {
      const opts = { canvasId: canvas.id, range, nowMs };
      const [a, b] = await Promise.all([reader.stats(opts), reader.stats(opts)]);
      assert.deepEqual(a, computeDrawingStats(app.dbCtx, app.events, opts));
      assert.deepEqual(a, b);
      assert.equal(a.totalStrokes, 12);
    }
    const inPlace = await createContributorsAnalyzer(app.dbCtx, app.config.limits).analyzeCanvas(canvas.id);
    assert.equal(inPlace.totalArtists, 3);
    assert.deepEqual(await reader.contributors(canvas.id), inPlace);
    const mine = app.dbCtx.db.prepare("SELECT s.id FROM strokes s JOIN people p ON p.id = s.session_id WHERE p.name = 's1'").all().map((r) => r.id);
    removeStrokes(app.dbCtx, { ids: mine, nowMs, limits: app.config.limits });
    assert.equal((await reader.contributors(canvas.id)).totalArtists, 2, 'a removed artist is gone at once');
    await assert.rejects(reader.contributors(999), { status: 404 });
    const unfinished = reader.stats({ canvasId: canvas.id, range: '24h', nowMs: nowMs + 60_000 });
    const refused = assert.rejects(unfinished, /stopped/);
    await reader.stop();
    await refused;
  } finally {
    await reader.stop();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
