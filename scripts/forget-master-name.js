// Forgets the owner's chosen username, so that /master/init opens once more. The password stays the same.
// Safe while the server is running. Usage: node scripts/forget-master-name.js [dataDir]
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync(join(process.argv[2] ?? process.env.DATA_DIR ?? './data', 'canvas.db'), { open: true });
try {
  db.exec('PRAGMA busy_timeout = 5000');
  const { changes } = db.prepare("DELETE FROM app_meta WHERE key = 'master_name'").run();
  console.log(changes ? 'Forgotten. Choose a new username at /master/init.' : 'No username was chosen yet. Open /master/init.');
} finally { db.close(); }
