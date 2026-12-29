// Copies every SQLite database in the data folder. Safe while the server is running.
// Usage: node scripts/backup.js [dataDir] [outDir]
import { mkdirSync, openSync, readSync, closeSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.argv[2] ?? process.env.DATA_DIR ?? './data';
const outDir = process.argv[3] ?? join(dataDir, 'backups');

function isSqlite(path) {
  const fd = openSync(path, 'r'), head = Buffer.alloc(16);
  try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
  return head.toString('latin1') === 'SQLite format 3\0';
}

const found = readdirSync(dataDir, { withFileTypes: true })
  .filter((f) => f.isFile() && isSqlite(join(dataDir, f.name)));
if (!found.length) {
  console.error(`No databases found in ${dataDir}`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
for (const { name } of found) {
  const target = join(outDir, `${stamp}-${name}`);
  const db = new DatabaseSync(join(dataDir, name));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally { db.close(); }
  console.log(target);
}
