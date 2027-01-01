// Dashboard numbers and the contributors list, without a hiccup for the people drawing: going through
// hundreds of thousands of strokes takes a second or more, so on a big canvas a worker thread does it
// with its own read-only connection.

import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { createContributorsAnalyzer } from './contributors.js';
import { REPORT_SQL } from './db.js';
import { markQueries } from './mark-queries.js';
import { computeDrawingStats } from './stats.js';

const SMALL_DB_STROKES = 5000; // quick enough to do right away
const FRESH_MS = 8000;
const IDLE_MS = 120_000;

if (!isMainThread && workerData && workerData.reports) {
  const db = new DatabaseSync(workerData.dbPath, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000;');
  const stmts = markQueries(db, Object.fromEntries(Object.entries(REPORT_SQL).map(([name, sql]) => [name, db.prepare(sql)])));
  const contributors = createContributorsAnalyzer({ db, stmts }, workerData.limits);
  const jobs = {
    stats: ({ opts, connected }) => computeDrawingStats({ db, stmts }, { size: 0, getConnectedPainterKeys: () => connected }, opts),
    contributors: ({ rootId, safe }) => contributors.analyzeCanvas(rootId, { safe }),
  };
  // One after the other, as a list takes hundreds of MB on a full canvas; and each in a transaction, so
  // that marks which are being packed meanwhile are seen once
  let last = Promise.resolve();
  const run = (job, args) => {
    const mine = last.then(async () => {
      db.exec('BEGIN');
      try { return await jobs[job](args); } finally { db.exec('COMMIT'); }
    });
    last = mine.catch(() => {});
    return mine;
  };
  parentPort.on('message', async ({ id, job, args }) => {
    try {
      parentPort.postMessage({ id, result: await run(job, args) });
    } catch (err) {
      parentPort.postMessage({ id, error: err.message, status: err.status });
    }
  });
}

export function createReports(dbCtx, events, limits, { smallDb = SMALL_DB_STROKES } = {}) {
  const local = createContributorsAnalyzer(dbCtx, limits);
  const answers = new Map(); // what was asked -> { at, promise }
  const waiting = new Map(); // request id -> { resolve, reject }
  let worker = null;
  let nextId = 1;
  let idleTimer = null;

  function stop() {
    clearTimeout(idleTimer);
    answers.clear();
    for (const w of waiting.values()) w.reject(new Error('reports stopped'));
    waiting.clear();
    const old = worker;
    worker = null;
    return old ? old.terminate() : Promise.resolve();
  }

  function restIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (waiting.size > 0) restIdle(); else stop(); }, IDLE_MS);
    idleTimer.unref();
  }

  function getWorker() {
    if (worker) return worker;
    const mine = new Worker(fileURLToPath(import.meta.url), { workerData: { reports: true, dbPath: dbCtx.dbPath, limits } });
    mine.unref();
    mine.on('message', ({ id, result, error, status }) => {
      const w = waiting.get(id);
      waiting.delete(id);
      if (w && error) w.reject(Object.assign(new Error(error), status ? { status } : {}));
      else if (w) w.resolve(result);
    });
    mine.on('error', () => { if (worker === mine) stop(); });
    worker = mine;
    return mine;
  }

  function ask(job, args) {
    restIdle();
    return new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      getWorker().postMessage({ id, job, args });
    });
  }

  const isSmall = () => dbCtx.dbPath === ':memory:'
    || dbCtx.stmts.listAllCanvasRows.all().reduce((n, c) => n + c.stroke_count, 0) <= smallDb;

  // Everyone who asks within a few seconds gets the same answer.
  function shared(key, at, job, args) {
    let hit = answers.get(key);
    if (!hit || Math.abs(at - hit.at) > FRESH_MS) {
      const mine = { at, promise: ask(job, args()) };
      hit = mine;
      answers.delete(key);
      answers.set(key, mine);
      if (answers.size > 16) answers.delete(answers.keys().next().value);
      mine.promise.catch(() => { if (answers.get(key) === mine) answers.delete(key); });
    }
    return hit.promise;
  }

  async function stats(opts) {
    if (isSmall()) return computeDrawingStats(dbCtx, events, opts);
    const answer = await shared(`stats:${opts.canvasId}:${opts.range}`, opts.nowMs, 'stats',
      () => ({ opts, connected: [...events.getConnectedPainterKeys()] }));
    return { ...answer, connectedViewers: events.size };
  }

  function contributors(rootId, { safe = true } = {}) {
    if (isSmall()) return local.analyzeCanvas(rootId, { safe });
    // Not `shared`: a name removed a second ago must be gone. The caller keeps the answer (answers.js).
    return ask('contributors', { rootId, safe });
  }

  return { stats, contributors, stop };
}
