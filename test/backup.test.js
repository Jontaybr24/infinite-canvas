import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const run = (...args) => spawnSync(process.execPath, ['scripts/backup.js', ...args], { encoding: 'utf8' });

test('backs up a database that is open in WAL mode, and skips other files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-backup-')), out = join(dir, 'out');
  try {
    assert.equal(run(dir, out).status, 1);
    const db = new DatabaseSync(join(dir, 'canvas.db'));
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t(v); INSERT INTO t VALUES (42)');
    writeFileSync(join(dir, 'secret'), 'not a database');
    const result = run(dir, out);
    db.close();
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(out);
    assert.equal(files.length, 1);
    const copy = new DatabaseSync(join(out, files[0]));
    assert.equal(copy.prepare('SELECT v FROM t').get().v, 42);
    copy.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Dockerfile includes the backup script directory', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8');
  assert.match(dockerfile, /^COPY\s+scripts\/\s+\.\/scripts\/\s*$/m);
});
