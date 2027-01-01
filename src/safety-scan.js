// Rescan of all saved strokes after the Safe Mode rules changed. Reading 350,000 strokes takes half a
// minute, so it runs in a worker thread and the site stays quick; results are saved in small steps.

import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { marksOf } from './mark-store.js';
import { CURRENT_SAFETY_VERSION, classifyAll, classifySpaceRows } from './safety.js';
import { attachViews, isSpaceFace } from './space-strokes.js';

const SMALL_DB_STROKES = 2000; // small enough to scan at once during startup
const SAVE_STEP = 400;

if (!isMainThread && workerData && workerData.safetyScan) {
  const db = new DatabaseSync(workerData.dbPath, { readOnly: true });
  const marks = marksOf(db);
  db.exec('BEGIN'); // marks that are being packed meanwhile are seen once
  function* load(canvasId) {
    for (const r of marks.each(canvasId)) if (r.removed_at == null) yield { ...r };
  }
  const views = { stmts: { getSpaceStroke: db.prepare('SELECT * FROM strokes_space WHERE id = ?') } };
  for (const { id: canvasId, face } of workerData.sheets) {
    const readAt = Date.now();
    let found;
    if (isSpaceFace(face)) {
      const rows = attachViews(views, [...load(canvasId)], face);
      found = { map: classifySpaceRows(rows), maxId: rows.length > 0 ? rows[rows.length - 1].id : 0 };
    } else found = classifyAll(load(canvasId));
    const { map, maxId } = found;
    const flags = Array.from(map, ([id, v]) => [id, v.flag, v.reason, v.score]);
    parentPort.postMessage({ canvasId, maxId, flags, readAt });
  }
  db.exec('COMMIT');
  db.close();
  parentPort.postMessage({ done: true });
}

// After a start: every sheet, if the rules are not the ones of the last check.
export function startSafetyScan(dbCtx, safety, opts) {
  const { stmts } = dbCtx;
  if (stmts.getMeta.get('safety_version')?.value === CURRENT_SAFETY_VERSION) {
    return { done: Promise.resolve(false), stop() {} };
  }
  return scanSheets(dbCtx, safety, stmts.listAllCanvasRows.all(), {
    ...opts, finish: () => stmts.setMeta.run('safety_version', CURRENT_SAFETY_VERSION),
  });
}

export function scanSheets(dbCtx, safety, sheets, { onFlags = () => {}, log = () => {}, finish = () => {} } = {}) {
  const { stmts } = dbCtx;
  const total = sheets.reduce((n, c) => n + c.stroke_count, 0);
  if (dbCtx.dbPath === ':memory:' || total <= SMALL_DB_STROKES) {
    for (const c of sheets) safety.backfillCanvas(c.id);
    finish();
    return { done: Promise.resolve(true), stop() {} };
  }

  let stopped = false;
  const changedRows = dbCtx.db.prepare(`
    SELECT id, flag, flag_reason FROM strokes
    WHERE canvas_id = ? AND id <= ? AND removed_at IS NULL AND flag IS NOT NULL AND flag_override IS NULL`);

  async function save({ canvasId, maxId, flags, readAt }) {
    const found = new Map(flags.map(([id, flag, reason, score]) => [id, { flag, reason, score }]));
    const before = new Map(changedRows.all(canvasId, maxId).map((r) => [r.id, r]));
    const touched = [];
    for (const [id, v] of found) {
      const b = before.get(id);
      if (!b || b.flag !== v.flag || b.flag_reason !== v.reason) touched.push(id);
    }
    for (const id of before.keys()) if (!found.has(id)) touched.push(id);
    for (let i = 0; i < touched.length && !stopped; i += SAVE_STEP) {
      const rows = [];
      for (const id of touched.slice(i, i + SAVE_STEP)) {
        // People went on drawing since this sheet was read; what was judged since then knows more
        if (safety.judgedSince(id, readAt)) continue;
        const r = stmts.getStrokeWithBbox.get(id);
        if (r && r.removed_at == null) rows.push(r);
      }
      const res = safety.applyEvaluatedRows(canvasId, rows, found);
      if (res.updates.length > 0) onFlags(canvasId, res);
      await new Promise((resolve) => { setImmediate(resolve); });
    }
  }

  // With a limit of its own the worker cleans up in time, and at worst only the check fails, never the site.
  const worker = new Worker(fileURLToPath(import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 900 },
    workerData: { safetyScan: true, dbPath: dbCtx.dbPath, sheets: sheets.map((c) => ({ id: c.id, face: c.face })) },
  });
  worker.unref();
  safety.watch(true);
  const startedAt = Date.now();
  let queue = Promise.resolve();
  const done = new Promise((resolve) => {
    worker.on('message', (msg) => {
      queue = queue.then(() => {
        if (stopped) return null;
        if (!msg.done) return save(msg);
        finish();
        log(`Safe Mode check of ${total} strokes finished in ${Math.round((Date.now() - startedAt) / 1000)} s`);
        return resolve(true);
      }).catch((err) => { log(`Safe Mode check failed: ${err.message}`); resolve(false); });
    });
    worker.on('error', (err) => { log(`Safe Mode check failed: ${err.message}`); resolve(false); });
    worker.on('exit', () => { queue.then(() => resolve(false)); });
  });
  done.then(() => queue).finally(() => safety.watch(false));
  return {
    done,
    stop() {
      stopped = true;
      return worker.terminate();
    },
  };
}
