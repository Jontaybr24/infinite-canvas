import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { LIMITS } from '../src/config.js';
import { undoStroke } from '../src/strokes.js';

// The database of a site from before v1.0: long keys in every stroke, and the old indexes.
function makeOld(dir, count) {
  const { db, stmts, close } = openDb(dir);
  stmts.insertCanvas.run('Old', 1000, null, 50_000_000);
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const id = Number(stmts.insertStroke.run(1, `session-${i % 3}`.padEnd(32, 'x'), `ip-${i % 2}`.padEnd(64, 'y'),
      'pen', '#112233', 1, 4, 7, i * 50, 0, 1, Buffer.from([2, 2, 4, 4]), 20, 50, 5, now).lastInsertRowid);
    stmts.insertStrokeRt.run(id, i * 50, i * 50 + 9, 0, 9, 1);
    if (i % 4) db.prepare('UPDATE strokes SET painter_key = ? WHERE id = ?').run(`painter-${i % 3}`.padEnd(32, 'z'), id);
  }
  db.exec(`
    UPDATE canvases SET stroke_count = ${count}, bytes = ${count * 50}, total_strokes = ${count}, total_bytes = ${count * 50};
    DROP TABLE people; DROP INDEX idx_strokes_time; DROP INDEX idx_strokes_session;
    CREATE INDEX idx_strokes_canvas_session ON strokes(canvas_id, session_id);
    CREATE INDEX idx_strokes_stats ON strokes(canvas_id, created_at, ink, brush, painter_key, session_id) WHERE removed_at IS NULL;
    PRAGMA user_version = 0`);
  close();
  return now;
}

test('an older database gets short visitor ids once, with a backup, and people still own their strokes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-people-'));
  try {
    const now = makeOld(dir, 3000);
    const before = statSync(join(dir, 'canvas.db')).size;
    openDb(dir).close();
    assert.ok(statSync(join(dir, 'canvas.db')).size < before * 0.6);
    const ctx = openDb(dir); // a second start changes nothing
    assert.equal(readdirSync(join(dir, 'backups')).length, 1);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM people').get().n, 8);
    assert.equal(ctx.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const mine = 'session-1'.padEnd(32, 'x');
    const who = ctx.stmts.getStrokePeople.get(2);
    assert.deepEqual({ ...who }, { canvas_id: 1, session: mine, ip: 'ip-1'.padEnd(64, 'y'), painter: 'painter-1'.padEnd(32, 'z') });
    assert.equal(ctx.stmts.getStrokePeople.get(1).painter, null);
    const undo = (sessionId) => undoStroke(ctx, { strokeId: 2, sessionId, nowMs: now + 1000, limits: LIMITS });
    assert.equal(undo('session-2'.padEnd(32, 'x')).status, 403);
    assert.equal(undo(ctx.db.prepare('SELECT session_id FROM strokes WHERE id = 2').get().session_id).status, 403);
    assert.equal(undo(mine).ok, true);
    ctx.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('without a good copy the old database is not touched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-people-'));
  try {
    makeOld(dir, 10);
    writeFileSync(join(dir, 'backups'), 'in the way'); // no folder can be made here
    assert.throws(() => openDb(dir), /backup failed/);
    rmSync(join(dir, 'backups'));
    const ctx = openDb(dir);
    assert.equal(ctx.stmts.getStrokePeople.get(2).session, 'session-1'.padEnd(32, 'x'));
    ctx.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
