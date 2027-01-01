// Packs old marks in the background (mark-store.js): one block, a pause, the next. A mark is left alone until
// nobody can undo it any more. Before the first time the database is copied, afterwards its file is made smaller.

import fs from 'node:fs';
import path from 'node:path';
import { packMarksAside } from './mark-block.js';
import { BLOCK_MARKS } from './mark-store.js';

const LOOK_MS = 60_000;
const PAUSE_MS = 40;
const DAY_MS = 86_400_000;
const FEW = 64; // so many are packed together if they have been waiting for a day
const DONE_KEY = 'marks_packed';

export function createSealer(dbCtx, { limits, nowFn, log = () => {}, backup, lookMs = LOOK_MS, pauseMs = PAUSE_MS }) {
  const { db, stmts, marks } = dbCtx;
  const sheets = db.prepare('SELECT canvas_id AS id, COUNT(*) AS n FROM strokes GROUP BY canvas_id');
  let timer = null;
  let stopped = false;
  let running = Promise.resolve(0);

  const pause = () => new Promise((resolve) => { setTimeout(resolve, pauseMs); });

  async function sealSheet(id) {
    let total = 0;
    while (!stopped) {
      const now = nowFn();
      let rows = marks.ripe(id, now - limits.UNDO_WINDOW_MS, BLOCK_MARKS);
      if (rows.length === 0) rows = marks.ripe(id, now - DAY_MS, FEW);
      if (rows.length === 0) return total;
      const data = await packMarksAside(rows);
      if (stopped) return total;
      total += dbCtx.tx(() => marks.put(id, rows, data));
      await pause();
    }
    return total;
  }

  async function lookOver() {
    let total = 0;
    for (const { id, n } of sheets.all()) if (!stopped && n >= FEW) total += await sealSheet(id);
    if (!stopped && total > 0 && !stmts.getMeta.get(DONE_KEY)) {
      shrink();
      stmts.setMeta.run(DONE_KEY, '1');
      log(`${total} old marks were packed`);
    }
    return total;
  }

  // Gives the room of the old rows back; the site works just the same without
  function shrink() {
    if (dbCtx.dbPath === ':memory:') return;
    try {
      const { page_count: pages } = db.prepare('PRAGMA page_count').get();
      const { freelist_count: free } = db.prepare('PRAGMA freelist_count').get();
      const { page_size: size } = db.prepare('PRAGMA page_size').get();
      const disk = fs.statfsSync(path.dirname(dbCtx.dbPath));
      if (disk.bavail * disk.bsize < (pages - free) * size * 3) throw new Error('not enough free disk space');
      db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (err) { log(`Could not shrink the database file: ${err.message}`); }
  }

  // One look at all sheets; a second caller waits for the first
  const look = () => {
    running = running.catch(() => 0).then(() => (stopped ? 0 : lookOver()));
    return running;
  };

  function start() {
    const first = !stmts.getMeta.get(DONE_KEY) && sheets.all().some((s) => s.n >= BLOCK_MARKS);
    if (first && dbCtx.dbPath !== ':memory:') backup();
    const again = () => {
      look().catch((err) => log(`Packing old marks failed: ${err.message}`)).finally(() => {
        if (stopped) return;
        timer = setTimeout(again, lookMs);
        timer.unref();
      });
    };
    timer = setTimeout(again, Math.min(lookMs, 5000));
    timer.unref();
  }

  return { start, look, stop() { stopped = true; clearTimeout(timer); return running.catch(() => 0); } };
}
