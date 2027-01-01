// Server start-up, graceful shutdown, and createApp() factory for tests.

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseConfig } from './src/config.js';
import { backupBefore, openDb } from './src/db.js';
import { createRateLimiter } from './src/budget.js';
import { checkScheduledClose, resolveRootId } from './src/canvases.js';
import { createAuth } from './src/auth.js';
import { createEventHub } from './src/events.js';
import { findOldDives } from './src/dives.js';
import { anchorOldMarks } from './src/space-strokes.js';
import { createSafetyManager } from './src/safety.js';
import { createCanvasImporter } from './src/canvas-file.js';
import { scanSheets, startSafetyScan } from './src/safety-scan.js';
import { publishReleaseNotes, seedInitialPostsIfNeeded } from './src/posts.js';
import { createSealer } from './src/sealer.js';
import { createReports } from './src/reports.js';
import { createReportNews } from './src/report-news.js';
import { createWebPush } from './src/web-push.js';
import { spacesFor } from './src/spaces.js';
import { createRouter } from './src/routes.js';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

// fetchFn: what notifications go out with; tests pass their own
export function createApp({ env = process.env, dataDir, now, overrides = {}, fetchFn } = {}) {
  const nowFn = typeof now === 'function' ? now : () => Date.now();
  const config = parseConfig(env, {
    ...overrides,
    ...(dataDir !== undefined ? { dataDir } : {}),
  });

  const dbCtx = openDb(config.dataDir);
  const auth = createAuth(config, nowFn, dbCtx);
  const events = createEventHub(config.limits, (cid) => resolveRootId(dbCtx, cid));
  const rateLimiter = createRateLimiter(config.limits);
  const safety = createSafetyManager(dbCtx, config.limits);

  // Close any canvas whose scheduled time passed while the server was down.
  checkScheduledClose(dbCtx, nowFn(), config.limits);
  const importer = createCanvasImporter(dbCtx, config.limits);
  importer.clearLeftover();
  // Check all saved strokes again when the Safe Mode rules changed (in the background on a big site).
  const scanOptions = {
    onFlags: (sheetId, res) => events.emit(sheetId, 'flags', { updates: res.updates, bboxes: res.bboxes, rev: res.rev }),
    log: (msg) => { if (config.nodeEnv !== 'test') console.log(msg); },
  };
  const safetyScan = startSafetyScan(dbCtx, safety, scanOptions);
  // An imported canvas that was judged by other rules. One check at a time: a big one takes 800 MB.
  let lastScan = safetyScan;
  const checkSheets = (ids) => {
    const before = lastScan;
    let scan = null;
    let stopped = false;
    lastScan = {
      done: before.done.then(() => {
        if (stopped) return false;
        scan = scanSheets(dbCtx, safety, ids.map((id) => dbCtx.stmts.getCanvasById.get(id)), scanOptions);
        return scan.done;
      }),
      stop() { stopped = true; before.stop(); return scan?.stop(); },
    };
    lastScan.done.catch((err) => scanOptions.log(`Safe Mode check failed: ${err.message}`));
  };
  findOldDives(dbCtx);
  anchorOldMarks(dbCtx);
  spacesFor(dbCtx).unlocks.countOld();
  // One-time seed of initial user-facing What's New patch notes.
  seedInitialPostsIfNeeded(dbCtx, nowFn());
  publishReleaseNotes(dbCtx, nowFn());

  const sealer = createSealer(dbCtx, {
    limits: config.limits, nowFn, log: scanOptions.log,
    backup: () => backupBefore(dbCtx.db, dbCtx.dbPath, 'pre-1.9', 'the packing of old marks'),
  });
  sealer.start();
  // Spaces that were given back, once nobody can undo that any more
  let purging = false;
  const purger = setInterval(() => {
    if (purging || closed) return;
    purging = true;
    spacesFor(dbCtx).purge(nowFn(), config.limits, () => closed).catch((err) => scanOptions.log(`Deleting a space failed: ${err.message}`)).finally(() => { purging = false; });
  }, 60_000);
  purger.unref();

  let closed = false;
  const reports = createReports(dbCtx, events, config.limits);

  const push = createWebPush({ dataDir: config.dataDir, nowFn, fetchFn });
  const reportNews = createReportNews({ dbCtx, auth, events, push, nowFn, limits: config.limits, log: scanOptions.log });

  const handler = createRouter({
    reportNews,
    dbCtx,
    config,
    auth,
    events,
    rateLimiter,
    safety,
    reports,
    importer,
    checkSheets,
    nowFn,
    rootDir: ROOT_DIR,
  });

  let toldAboutProxy = config.trustProxy;
  const server = http.createServer((req, res) => {
    if (!toldAboutProxy && req.headers['x-forwarded-for']) {
      toldAboutProxy = true;
      console.warn('Requests come through a proxy, but TRUST_PROXY is not 1: all visitors share one ink tank and one daily limit.');
    }
    handler(req, res);
  });

  const scheduler = setInterval(() => {
    const closed = checkScheduledClose(dbCtx, nowFn(), config.limits);
    if (closed) events.emit(closed.id, 'closed', { canvas: closed });
  }, 1000);
  if (typeof scheduler.unref === 'function') scheduler.unref();

  function close() {
    if (closed) return Promise.resolve();
    closed = true;
    clearInterval(scheduler);
    clearInterval(purger);
    lastScan.stop();
    sealer.stop();
    reports.stop();
    reportNews.stop();
    events.closeAll();
    return new Promise((resolve) => {
      if (!server.listening) {
        dbCtx.close();
        resolve();
        return;
      }
      server.close(() => {
        dbCtx.close();
        resolve();
      });
      setTimeout(() => server.closeAllConnections(), 2000).unref(); // half-sent requests
    });
  }

  function listen(port = config.port, host = '0.0.0.0') {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        const addr = server.address();
        dbCtx.spatial.outer.refresh(dbCtx.stmts.listAllCanvasRows.all().map((c) => c.id), 20);
        // Pre-warm the active canvas AND all its 3D child sheets asynchronously in small non-blocking chunks
        if (dbCtx.spatial && typeof dbCtx.spatial.prewarmCanvas === 'function') {
          const openRow = dbCtx.stmts.getOpenCanvas.get();
          if (openRow) {
            const sheets = [openRow, ...dbCtx.stmts.listChildSheets.all(openRow.id)];
            setImmediate(async () => {
              for (const sh of sheets) {
                if (closed) break;
                if (sh.stroke_count > 0) {
                  await dbCtx.spatial.prewarmCanvas(sh).catch(() => {});
                }
              }
            });
          }
        }
        resolve(addr);
      });
    });
  }

  return { server, dbCtx, sealer, config, events, safety, safetyScan, listen, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const app = createApp();
  app.listen().then((addr) => {
    console.log(`Infinite Canvas listening on http://localhost:${addr.port}`);
  }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });

  const shutdown = () => {
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
