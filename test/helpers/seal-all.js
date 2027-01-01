// `npm run test:packed`: after every saved change all plain marks go into blocks at once. The site has to
// behave just as it does with ordinary rows. Left out in package.json: tests that look into the table `strokes`.

import { DatabaseSync } from 'node:sqlite';
import { marksOf } from '../../src/mark-store.js';

const { exec } = DatabaseSync.prototype;
let busy = false;
DatabaseSync.prototype.exec = function packedExec(text) {
  exec.call(this, text);
  if (text !== 'COMMIT' || busy) return;
  if (!this.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mark_blocks'").get()) return;
  busy = true;
  try {
    exec.call(this, 'BEGIN IMMEDIATE');
    for (const { id } of this.prepare('SELECT DISTINCT canvas_id AS id FROM strokes').all()) while (marksOf(this).seal(id, Number.MAX_SAFE_INTEGER, 1) > 0);
    exec.call(this, 'COMMIT');
  } catch (err) {
    exec.call(this, 'ROLLBACK');
    throw err;
  } finally {
    busy = false;
  }
};
