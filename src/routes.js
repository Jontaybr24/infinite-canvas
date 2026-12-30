// Public HTTP routing, static page serving, and dispatch to /admin routes.

import path from 'node:path';
import zlib from 'node:zlib';
import { getBudgetSnapshot } from './budget.js';
import {
  checkScheduledClose,
  formatRootCanvas,
  getLatestCanvas,
  getRootCanvasById,
  listClosedCanvases,
} from './canvases.js';
import {
  addStroke,
  queryTile,
  undoStroke,
} from './strokes.js';
import { createAdminHandler } from './admin-routes.js';
import { createModHandler } from './mod-routes.js';
import { createUserHandler } from './user-routes.js';
import { createFlaggedScanner } from './flagged.js';
import { createContributorsAnalyzer } from './contributors.js';
import { listPublicPosts } from './posts.js';
import { createSafetyManager } from './safety.js';
import {
  acceptsGzip,
  parseIntParam,
  readJsonBody,
  resolveSafeFile,
  sendBody,
  sendJson,
  serveStaticFile,
  setBaseHeaders,
} from './http-utils.js';

export function createRouter({ dbCtx, config, auth, events, rateLimiter, safety, nowFn, rootDir }) {
  const publicDir = path.join(rootDir, 'public');
  const adminDir = path.join(rootDir, 'admin');
  const limits = config.limits;
  const safetyMgr = safety || createSafetyManager(dbCtx, limits);

  function maybeCheckSchedule() {
    const closed = checkScheduledClose(dbCtx, nowFn(), limits);
    if (closed) events.emit(closed.id, 'closed', { canvas: closed });
    return closed;
  }

  const flaggedScanner = createFlaggedScanner(dbCtx, limits);
  const contributorsAnalyzer = createContributorsAnalyzer(dbCtx, limits);

  const handleAdmin = createAdminHandler({
    dbCtx,
    config,
    auth,
    events,
    flaggedScanner,
    safety: safetyMgr,
    nowFn,
    adminDir,
    maybeCheckSchedule,
  });

  const handleMod = createModHandler({
    dbCtx,
    config,
    auth,
    events,
    flaggedScanner,
    safety: safetyMgr,
    nowFn,
    adminDir,
    maybeCheckSchedule,
  });

  const handleUser = createUserHandler({
    dbCtx,
    config,
    auth,
    nowFn,
    publicDir,
  });

  return async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }

    const pathname = url.pathname;
    const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/')
      || pathname === '/master' || pathname.startsWith('/master/');
    const isModRoute = pathname === '/mod' || pathname.startsWith('/mod/');
    setBaseHeaders(res, isAdminRoute || isModRoute);

    try {
      if (isAdminRoute) {
        await handleAdmin(req, res, pathname);
        return;
      }
      if (isModRoute) {
        await handleMod(req, res, pathname);
        return;
      }

      if (await handleUser(req, res, pathname)) {
        return;
      }

      const method = req.method;

      // Public API
      if (pathname === '/api/state' && method === 'GET') {
        maybeCheckSchedule();
        const nowMs = nowFn();
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        auth.getOrCreatePainterKey(req, res);
        const ipKey = auth.getIpKey(req);
        const isMaster = auth.isMaster(req);
        const row = getLatestCanvas(dbCtx);
        const canvas = formatRootCanvas(dbCtx, row, nowMs, limits);
        const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, limits);
        sendJson(req, res, 200, { canvas, me }, { 'Cache-Control': 'no-store' });
        return;
      }

      if (pathname === '/api/canvases' && method === 'GET') {
        maybeCheckSchedule();
        const canvases = listClosedCanvases(dbCtx, nowFn(), limits);
        sendJson(req, res, 200, { canvases }, { 'Cache-Control': 'no-store' });
        return;
      }

      if (pathname === '/api/posts' && method === 'GET') {
        sendJson(req, res, 200, listPublicPosts(dbCtx), { 'Cache-Control': 'no-store' });
        return;
      }

      let m = pathname.match(/^\/api\/canvases\/(\d+)$/);
      if (m && method === 'GET') {
        maybeCheckSchedule();
        const row = getRootCanvasById(dbCtx, Number(m[1]));
        if (!row) { sendJson(req, res, 404, { error: 'Canvas not found' }); return; }
        const bounds = dbCtx.stmts.getCanvasTimeBounds.get(row.id, row.id);
        const canvas = formatRootCanvas(dbCtx, row, nowFn(), limits);
        canvas.timeRange = bounds && bounds.minAt != null
          ? { minAt: bounds.minAt, maxAt: bounds.maxAt }
          : null;
        sendJson(req, res, 200, { canvas }, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/contributors$/);
      if (m && method === 'GET') {
        maybeCheckSchedule();
        const safeParam = url.searchParams.get('safe');
        const safe = safeParam !== '0' && safeParam !== 'false';
        const report = contributorsAnalyzer.analyzeCanvas(Number(m[1]), { safe });
        sendJson(req, res, 200, report, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/tiles\/(-?\d+)\/(-?\d+)\/(-?\d+)$/);
      if (m && (method === 'GET' || method === 'HEAD')) {
        const cid = Number(m[1]);
        const z = parseIntParam(m[2]);
        const x = parseIntParam(m[3]);
        const y = parseIntParam(m[4]);
        if (!Number.isInteger(z) || z < limits.ZOOM_MIN_EXP || z > limits.ZOOM_MAX_EXP
          || !Number.isInteger(x) || !Number.isInteger(y)) {
          sendJson(req, res, 400, { error: 'Invalid tile coordinates' });
          return;
        }
        const canvasRow = dbCtx.stmts.getCanvasById.get(cid);
        if (!canvasRow) {
          sendJson(req, res, 404, { error: 'Canvas not found' });
          return;
        }
        const isClosed = canvasRow.state === 'closed';
        const etag = isClosed ? `W/"v2-c${cid}-r${canvasRow.rev}-z${z}-${x}-${y}"` : null;
        if (isClosed && req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' });
          res.end();
          return;
        }

        const wantGz = acceptsGzip(req);
        let cached = dbCtx.spatial ? dbCtx.spatial.getCachedResponse(cid, canvasRow.rev, z, x, y) : null;
        if (!cached) {
          const tile = queryTile(dbCtx, cid, z, x, y, limits);
          const jsonStr = tile.payloadJsons
            ? `{"rev":${tile.rev},"strokes":[${tile.payloadJsons.join(',')}],"echoes":${JSON.stringify(tile.echoes)},"complete":${tile.complete ? 'true' : 'false'}}`
            : JSON.stringify({
              rev: tile.rev,
              strokes: tile.strokes,
              echoes: tile.echoes,
              complete: tile.complete,
            });
          const jsonBuf = Buffer.from(jsonStr, 'utf8');
          const gzBuf = jsonBuf.length >= 512 ? zlib.gzipSync(jsonBuf, { level: 1 }) : null;
          if (dbCtx.spatial) {
            const tileWorld = limits.TILE_PX / (2 ** z);
            dbCtx.spatial.putCachedResponse(cid, tile.rev, z, x, y, {
              minx: x * tileWorld,
              maxx: (x + 1) * tileWorld,
              miny: y * tileWorld,
              maxy: (y + 1) * tileWorld,
            }, jsonBuf, gzBuf);
          }
          cached = { jsonBuf, gzBuf };
        }

        const hdrs = isClosed
          ? { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' }
          : { 'Cache-Control': 'no-store' };
        if (wantGz && cached.gzBuf) {
          sendBody(req, res, 200, 'application/json; charset=utf-8', cached.gzBuf, {
            ...hdrs,
            'Content-Encoding': 'gzip',
            Vary: 'Accept-Encoding',
          }, false);
        } else {
          sendBody(req, res, 200, 'application/json; charset=utf-8', cached.jsonBuf, hdrs, false);
        }
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/strokes$/);
      if (m && method === 'POST') {
        const cid = Number(m[1]);
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const painterKey = auth.getOrCreatePainterKey(req, res);
        const user = auth.getUser(req, dbCtx);
        const wantSign = user && (body?.signArt !== undefined ? Boolean(body.signArt) : Boolean(user.signArt));
        const ipKey = auth.getIpKey(req);
        const isMaster = auth.isMaster(req);
        const result = addStroke(dbCtx, {
          canvasId: cid,
          sessionId,
          painterKey,
          userId: user ? user.id : null,
          authorName: wantSign ? (user.displayName || user.username) : null,
          ipKey,
          isMaster,
          payload: body,
          nowMs: nowFn(),
          config,
          rateLimiter,
        });
        if (result.scheduledClosed) {
          events.emit(result.scheduledClosed.id, 'closed', { canvas: result.scheduledClosed });
        }
        if (result.closedCanvas) {
          events.emit(result.closedCanvas.id, 'closed', { canvas: result.closedCanvas });
        }
        if (!result.ok) {
          const hdrs = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
          sendJson(req, res, result.status, {
            error: result.error,
            reason: result.reason,
            retryAfter: result.retryAfter,
            me: result.me,
          }, hdrs);
          return;
        }
        // Evaluate local safety neighborhood on the target SHEET id (Trap #6)
        const sheetId = result.canvasId;
        const flagRes = safetyMgr.evaluateNeighborhood(sheetId, [{ ...result.bbox, q: result.stroke.q }], { allowClear: false });
        if (flagRes.updates.length > 0) {
          for (let i = 0; i < flagRes.updates.length; i++) {
            if (flagRes.updates[i].id === result.stroke.id && flagRes.updates[i].f > 0) {
              result.stroke.f = flagRes.updates[i].f;
            }
          }
        }
        if (result.createdSheet) {
          events.emit(result.rootId, 'sheet', result.createdSheet);
        }
        events.emit(sheetId, 'stroke', {
          stroke: result.stroke,
          bbox: result.bbox,
          face: result.face,
          bytes: result.canvas.bytes,
          strokeCount: result.canvas.strokeCount,
          fillRatio: result.canvas.fillRatio,
        });
        if (flagRes.updates.length > 0) {
          events.emit(sheetId, 'flags', {
            updates: flagRes.updates,
            bboxes: flagRes.bboxes,
            rev: flagRes.rev,
          });
        }
        if (result.canvas.closingSoon) {
          events.emit(result.rootId, 'status', { canvas: result.canvas });
        }
        sendJson(req, res, 201, {
          stroke: result.stroke,
          canvasId: sheetId,
          face: result.face,
          me: result.me,
          ...(flagRes.updates.length > 0 ? { flagUpdates: flagRes.updates } : {}),
        });
        return;
      }

      m = pathname.match(/^\/api\/strokes\/(\d+)$/);
      if (m && method === 'DELETE') {
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const isMaster = auth.isMaster(req);
        const result = undoStroke(dbCtx, {
          strokeId: Number(m[1]),
          sessionId,
          isMaster,
          nowMs: nowFn(),
          limits,
        });
        if (result.scheduledClosed) {
          events.emit(result.scheduledClosed.id, 'closed', { canvas: result.scheduledClosed });
        }
        if (!result.ok) {
          sendJson(req, res, result.status, { error: result.error, reason: result.reason });
          return;
        }
        events.emit(result.canvasId, 'remove', {
          ids: [result.id],
          bboxes: [result.bbox],
          rev: result.sheetRev,
          bytes: result.canvas.bytes,
          strokeCount: result.canvas.strokeCount,
        });
        const flagRes = safetyMgr.evaluateNeighborhood(result.canvasId, [{ ...result.bbox, q: result.q }]);
        if (flagRes.updates.length > 0) {
          events.emit(result.canvasId, 'flags', {
            updates: flagRes.updates,
            bboxes: flagRes.bboxes,
            rev: flagRes.rev,
          });
        }
        sendJson(req, res, 200, {
          ok: true,
          id: result.id,
          canvasId: result.canvasId,
          face: result.face,
          me: result.me,
        });
        return;
      }

      if (pathname === '/api/events' && method === 'GET') {
        const rawCid = url.searchParams.get('canvas');
        const cid = rawCid && /^\d+$/.test(rawCid) ? Number(rawCid) : null;
        const ipKey = auth.getIpKey(req);
        const painterKey = auth.getOrCreatePainterKey(req, null);
        const sub = events.subscribe(req, res, cid, ipKey, painterKey);
        if (!sub.ok) {
          sendJson(req, res, sub.status, { error: sub.error });
        }
        return;
      }

      // Public pages and static files
      if (method === 'GET' || method === 'HEAD') {
        if (pathname === '/robots.txt') {
          sendBody(req, res, 200, 'text/plain; charset=utf-8', Buffer.from('User-agent: *\nAllow: /\n'));
          return;
        }
        if (pathname === '/favicon.ico') {
          const f = resolveSafeFile(publicDir, 'favicon.svg');
          if (f) { serveStaticFile(req, res, f, false); return; }
        }
        if (pathname === '/') {
          const f = resolveSafeFile(publicDir, 'index.html');
          if (f) { serveStaticFile(req, res, f, false); return; }
        } else if (pathname === '/whats-new' || pathname === '/whats-new/') {
          const f = resolveSafeFile(publicDir, 'whats-new.html');
          if (f) { serveStaticFile(req, res, f, false); return; }
        } else if (pathname === '/sw.js') {
          const f = resolveSafeFile(publicDir, 'sw.js');
          if (f) {
            res.setHeader('Service-Worker-Allowed', '/');
            serveStaticFile(req, res, f, true);
            return;
          }
        } else if (pathname === '/gallery' || pathname === '/gallery/') {
          const f = resolveSafeFile(publicDir, 'gallery.html');
          if (f) { serveStaticFile(req, res, f, false); return; }
        } else if (/^\/gallery\/\d+$/.test(pathname)) {
          const f = resolveSafeFile(publicDir, 'view.html');
          if (f) { serveStaticFile(req, res, f, false); return; }
        } else {
          const f = resolveSafeFile(publicDir, pathname);
          if (f) { serveStaticFile(req, res, f, false); return; }
        }
      }

      sendJson(req, res, 404, { error: 'Not found' });
    } catch (err) {
      const status = err && Number.isInteger(err.status) ? err.status : 500;
      const msg = status >= 500 ? 'Internal server error' : err.message;
      if (!res.headersSent) {
        sendJson(req, res, status, { error: msg });
      }
    }
  };
}
