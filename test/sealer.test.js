import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { addStroke, removeStrokes, undoStroke } from '../src/strokes.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';

const MINUTE = 60_000;

async function withSite(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-seal-'));
  const clock = { at: 1_790_000_000_000 };
  const open = () => createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: dir, now: () => clock.at });
  const s = { dir, clock, app: open() };
  s.canvas = startCanvas(s.app.dbCtx, { title: 'Seal' }, clock.at, s.app.config).canvas;
  s.draw = (i, sessionId = 'a') => {
    const ox = (i % 40) * 30;
    const oy = Math.floor(i / 40) * 30;
    const res = addStroke(s.app.dbCtx, {
      canvasId: s.canvas.id, sessionId, painterKey: sessionId, ipKey: 'ip', isMaster: true, nowMs: clock.at, config: s.app.config,
      payload: { brush: 'pen', color: '#18181b', opacity: 1, width: 4, seed: i, ox, oy, q: 0.125,
        pts: toBase64(encodePoints([{ x: ox, y: oy, p: 0.5 }, { x: ox + 20, y: oy + 9, p: 0.5 }], ox, oy, 0.125)) },
    });
    assert.ok(res.ok, res.error);
    return res.stroke.id;
  };
  s.rows = () => s.app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM strokes').get().n;
  s.ids = () => [...s.app.dbCtx.marks.each(s.canvas.id)].filter((r) => r.removed_at == null).map((r) => r.id);
  s.restart = async () => { await s.app.close(); s.app = open(); };
  try { await run(s); } finally { await s.app.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('marks are packed when nobody can undo them any more, and the site goes on as before', async () => {
  await withSite(async (s) => {
    const ids = Array.from({ length: 600 }, (_, i) => s.draw(i));
    assert.equal(await s.app.sealer.look(), 0, 'not yet');
    s.clock.at += 11 * MINUTE;
    const fresh = s.draw(700);
    assert.equal(await s.app.sealer.look(), 512);
    assert.equal(s.rows(), 89);
    assert.deepEqual(s.ids(), [...ids, fresh]);
    s.clock.at += 25 * 60 * MINUTE;
    assert.equal(await s.app.sealer.look(), 89, 'the rest after a day');
    const { limits } = s.app.config;
    const late = undoStroke(s.app.dbCtx, { strokeId: ids[3], sessionId: 'a', ipKey: 'ip', nowMs: s.clock.at, limits });
    assert.equal(late.status, 403);
    assert.equal(removeStrokes(s.app.dbCtx, { ids: [ids[3]], nowMs: s.clock.at, limits }).removed.length, 1);
    assert.deepEqual(s.ids(), [...ids.filter((id) => id !== ids[3]), fresh]);
    await s.restart();
    assert.deepEqual(s.ids(), [...ids.filter((id) => id !== ids[3]), fresh]);
  });
});

test('a mark that is removed while its block is being made is not packed', async () => {
  await withSite(async (s) => {
    const ids = Array.from({ length: 512 }, (_, i) => s.draw(i));
    s.clock.at += 11 * MINUTE;
    const looking = s.app.sealer.look();
    await new Promise((resolve) => { setImmediate(resolve); });
    removeStrokes(s.app.dbCtx, { ids: [ids[9]], nowMs: s.clock.at, limits: s.app.config.limits });
    await looking;
    assert.deepEqual(s.ids(), ids.filter((id) => id !== ids[9]));
    assert.equal(s.rows(), 512);
  });
});

test('before the first packing the database is copied, and a site that stops in the middle loses nothing', async () => {
  await withSite(async (s) => {
    const ids = Array.from({ length: 1100 }, (_, i) => s.draw(i));
    const folder = path.join(s.dir, 'backups');
    fs.mkdirSync(folder, { recursive: true });
    const old = [1, 2, 3].map((d) => `pre-3d-2026-01-0${d}T00-00-00-000Z-canvas.db`);
    for (const f of [...old, 'pre-3d-mine.db', '2026-01-01T00-00-00-000Z-canvas.db']) fs.writeFileSync(path.join(folder, f), 'x');
    await s.restart();
    const left = fs.readdirSync(folder);
    assert.deepEqual(old.map((f) => left.includes(f)), [false, true, true], 'the newest three stay');
    assert.ok(left.includes('pre-3d-mine.db') && left.includes('2026-01-01T00-00-00-000Z-canvas.db'), 'copies of other people stay');
    const copies = () => fs.readdirSync(path.join(s.dir, 'backups')).filter((f) => f.startsWith('pre-1.9')).length;
    assert.equal(copies(), 1);
    s.clock.at += 11 * MINUTE;
    const looking = s.app.sealer.look();
    await new Promise((resolve) => { setImmediate(resolve); });
    await s.restart();
    await looking;
    assert.deepEqual(s.ids(), ids);
    await s.app.sealer.look();
    assert.equal(s.rows(), 76);
    assert.deepEqual(s.ids(), ids);
    const made = copies();
    await s.restart();
    assert.equal(copies(), made, 'only until the first packing is done');
  });
});
