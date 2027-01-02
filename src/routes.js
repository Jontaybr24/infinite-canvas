// Public HTTP routing, static page serving, and dispatch to /admin routes.

import path from 'node:path';
import zlib from 'node:zlib';
import {
  checkScheduledClose,
  formatRootCanvas,
  getLatestCanvas,
  getRootCanvasById,
  listClosedCanvases,
} from './canvases.js';
import {
  addStroke,
  faceSnapBytes,
  FACE_SNAP_SIZES,
  formatPublicStroke,
  queryTile,
  ownStrokeIds,
  undoStroke,
} from './strokes.js';
import { queryDives } from './dives.js';
import { queryFaceCast } from './face-cast.js';
import { SPACE_MAX_STROKES, isSpaceFace, querySpace } from './space-strokes.js';
import {
  encodeBinaryBatch,
} from '../public/shared/tile-bin.js';
import { SOLIDS, faceCount, parseSpaceKey } from '../public/shared/solids.js';
import { createAdminHandler } from './admin-routes.js';
import { createModHandler } from './mod-routes.js';
import { createUserHandler } from './user-routes.js';
import { createSpaceHandler, createSpaceNews, tellState } from './space-routes.js';
import { inkLimits } from './ink-pace.js';
import { spacesFor } from './spaces.js';
import { createFlagEvents } from './flag-events.js';
import { createDrawingFinder } from './drawings.js';
import { createReportTrust } from './report-trust.js';
import { createMyDrawings } from './my-drawings.js';
import { createFlagReviews } from './flag-reviews.js';
import { cleanReport, createDrawingReports } from './drawing-reports.js';
import { createRateLimiter, getBudgetSnapshot } from './budget.js';
import { createModerationApi } from './moderation-api.js';
import { createFlaggedScanner } from './flagged.js';
import { canvasState, createAnswers, sendPacked } from './answers.js';
import { listPublicPosts } from './posts.js';
import { createSafetyManager } from './safety.js';
import {
  acceptsBrotli,
  acceptsGzip,
  parseIntParam,
  readJsonBody,
  resolveSafeFile,
  sendBody,
  sendJson,
  serveStaticFile,
  setBaseHeaders,
} from './http-utils.js';

const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });
const asBuffer = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);

function encodeCompactTile(tile) {
  const brushes = [];
  const brushIdx = new Map();
  const colors = [];
  const colorIdx = new Map();
  const src = tile.strokes || [];
  const rows = new Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const s = src[i];
    let bi = brushIdx.get(s.brush);
    if (bi === undefined) { bi = brushes.length; brushIdx.set(s.brush, bi); brushes.push(s.brush); }
    let ci = colorIdx.get(s.color);
    if (ci === undefined) { ci = colors.length; colorIdx.set(s.color, ci); colors.push(s.color); }
    const row = [s.id, bi, ci, s.opacity, s.width, s.seed, s.ox, s.oy, s.q, s.pts, s.t ?? 0];
    if (s.f || s.cover) {
      row.push(s.f || 0);
      if (s.cover) row.push(s.cover);
    }
    rows[i] = row;
  }
  return JSON.stringify({
    v: 2,
    rev: tile.rev,
    b: brushes,
    c: colors,
    s: rows,
    e: tile.echoes,
    k: tile.complete ? 1 : 0,
  });
}

export function createRouter({
  dbCtx, config, auth, reports, events, rateLimiter, safety, importer, checkSheets, reportNews, nowFn, rootDir,
}) {
  const publicDir = path.join(rootDir, 'public');
  const adminDir = path.join(rootDir, 'admin');
  const limits = config.limits;
  const safetyMgr = safety || createSafetyManager(dbCtx, limits);

  // Answers to recent strokes: a page that lost the answer sends the stroke again with the same key.
  const recentPosts = new Map();
  function rememberPost(repeatKey, answer) {
    if (!repeatKey) return;
    recentPosts.set(repeatKey, answer);
    if (recentPosts.size > 4000) recentPosts.delete(recentPosts.keys().next().value);
  }

  // A sheet by id, once its strokes are in memory (at once, except on its first use)
  async function loadedSheet(cid) {
    const row = dbCtx.stmts.getCanvasById.get(cid);
    const wait = row && dbCtx.spatial.ready(row);
    if (!wait) return row;
    await wait;
    return dbCtx.stmts.getCanvasById.get(cid);
  }

  const answers = createAnswers();
  // Everybody who drew on a canvas; ready at once unless nobody has asked before
  function contributorsAnswer(id, safe) {
    const build = () => reports.contributors(id, { safe });
    const root = getRootCanvasById(dbCtx, id);
    if (!root) return build();
    const { state, size } = canvasState(dbCtx, root);
    return answers.get(`${id}:${safe}`, state, size, build);
  }

  function maybeCheckSchedule() {
    const closed = checkScheduledClose(dbCtx, nowFn(), limits);
    if (closed) tellState(dbCtx, events, 'closed', closed);
    return closed;
  }

  const flaggedScanner = createFlaggedScanner(dbCtx, limits);
  const flagEvents = createFlagEvents(dbCtx, events);
  const reviews = createFlagReviews(dbCtx, safetyMgr, limits);
  const drawings = createDrawingFinder(dbCtx);
  const myDrawings = createMyDrawings(dbCtx, limits);
  const mineLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 0.5, RATE_BURST: 8 });
  const drawingReports = createDrawingReports(dbCtx, safetyMgr, drawings, limits, createReportTrust(dbCtx, limits), (alarm) => reportNews.changed(true, alarm));
  const reportLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: limits.REPORTS_PER_HOUR / 3600, RATE_BURST: limits.REPORTS_PER_HOUR });
  // Nobody taps faster, and finding a whole drawing on a busy sheet takes up to 70 ms
  const outlineLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 1 });
  const spaceNews = createSpaceNews(dbCtx, events);
  const moderation = createModerationApi({ dbCtx, safety: safetyMgr, reviews, drawings, drawingReports, flagEvents, events, spaceNews, nowFn, limits });

  const handleAdmin = createAdminHandler({
    dbCtx,
    config,
    auth,
    events,
    reports,
    flaggedScanner,
    safety: safetyMgr,
    flagEvents,
    moderation,
    importer,
    checkSheets,
    nowFn,
    adminDir,
    maybeCheckSchedule,
  });

  const handleMod = createModHandler({
    dbCtx,
    config,
    auth,
    events,
    reports,
    flaggedScanner,
    safety: safetyMgr,
    flagEvents,
    moderation,
    nowFn,
    adminDir,
    maybeCheckSchedule,
  });

  const handleSpaces = createSpaceHandler({ dbCtx, config, auth, news: spaceNews, nowFn });
  const handleUser = createUserHandler({
    reportNews,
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
      if ((isAdminRoute || isModRoute) && req.method === 'GET') auth.keepSignedIn(req, res);
      if (isAdminRoute) {
        await handleAdmin(req, res, pathname);
        if (req.method !== 'GET') reportNews.changed(); // an answer or a deleted drawing
        return;
      }
      if (isModRoute) {
        await handleMod(req, res, pathname);
        if (req.method !== 'GET') reportNews.changed();
        return;
      }

      if (await handleSpaces(req, res, pathname, url)) return;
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
        const me = getBudgetSnapshot(dbCtx, sessionId, ipKey, nowMs, isMaster, inkLimits(dbCtx, limits, nowMs));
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
        const space = row && row.space_id != null ? spacesFor(dbCtx).byHome(row.id) : null;
        if (!row || (space && space.removedAt !== null)) { sendJson(req, res, 404, { error: space ? 'This space does not exist anymore.' : 'Canvas not found' }); return; }
        // The list of contributors takes seconds on a full canvas: start on it while people look around
        if (row.state === 'closed') contributorsAnswer(row.id, true).catch(() => {});
        const bounds = dbCtx.stmts.getCanvasTimeBounds.get(row.id, row.id);
        const canvas = formatRootCanvas(dbCtx, row, nowFn(), limits);
        canvas.timeRange = bounds && bounds.minAt != null
          ? { minAt: bounds.minAt, maxAt: bounds.maxAt }
          : null;
        if (space) canvas.space = spacesFor(dbCtx).inside(space, auth.getAccount(req, false)?.id ?? null, limits, nowFn());
        sendJson(req, res, 200, { canvas }, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/contributors$/);
      if (m && method === 'GET') {
        maybeCheckSchedule();
        const safeParam = url.searchParams.get('safe');
        const safe = safeParam !== '0' && safeParam !== 'false';
        sendPacked(req, res, await contributorsAnswer(Number(m[1]), safe));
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
        const canvasRow = await loadedSheet(cid);
        if (!canvasRow) {
          sendJson(req, res, 404, { error: 'Canvas not found' });
          return;
        }
        const fmt = url.searchParams.get('fmt');
        const isBin = fmt === 'b';
        const compact = fmt === 'c';
        const faceLod = url.searchParams.get('lod') === 'face';
        const isClosed = canvasRow.state === 'closed';
        const tagPrefix = faceLod
          ? (isBin ? 'v2fb' : 'v2fc')
          : isBin ? 'v2b' : compact ? 'v2c' : 'v2';
        const etag = isClosed ? `W/"${tagPrefix}-c${cid}-r${canvasRow.rev}-z${z}-${x}-${y}"` : null;
        if (isClosed && req.headers['if-none-match'] === etag) {
          res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' });
          res.end();
          return;
        }

        const wantGz = acceptsGzip(req);
        const wantBr = !wantGz && acceptsBrotli(req);
        const cacheKeyRev = `${tagPrefix}:${canvasRow.rev}`;
        let cached = dbCtx.spatial ? dbCtx.spatial.getCachedResponse(cid, cacheKeyRev, z, x, y) : null;
        if (!cached) {
          const tileOpts = { compact, ...(faceLod ? { compact: !isBin, maxStrokes: 360, minScreenPx: 3.2, skipEchoes: true, skipCover: true } : {}) };
          let rawBuf;
          if (isBin) {
            rawBuf = asBuffer(dbCtx.spatial.tileBytes(canvasRow, z, x, y, limits, tileOpts));
          } else {
            const tile = queryTile(dbCtx, cid, z, x, y, limits, tileOpts);
            rawBuf = Buffer.from(compact || faceLod ? encodeCompactTile(tile) : JSON.stringify({
              rev: tile.rev, strokes: tile.strokes, echoes: tile.echoes, complete: tile.complete,
            }), 'utf8');
          }
          // Binary tiles are already delta+zigzag varint packed (~15% gzip gain vs high CPU cost); serve raw unless huge.
          const minGzBytes = isBin ? 262144 : 512;
          const gzBuf = wantGz && rawBuf.length >= minGzBytes ? zlib.gzipSync(rawBuf, { level: 1 }) : null;
          const brBuf = !gzBuf && wantBr && rawBuf.length >= minGzBytes
            ? zlib.brotliCompressSync(rawBuf, {
              params: {
                [zlib.constants.BROTLI_PARAM_MODE]: isBin ? zlib.constants.BROTLI_MODE_GENERIC : zlib.constants.BROTLI_MODE_TEXT,
                [zlib.constants.BROTLI_PARAM_QUALITY]: 1,
              },
            })
            : null;
          if (dbCtx.spatial) {
            const tileWorld = limits.TILE_PX / (2 ** z);
            dbCtx.spatial.putCachedResponse(cid, cacheKeyRev, z, x, y, {
              minx: x * tileWorld,
              maxx: (x + 1) * tileWorld,
              miny: y * tileWorld,
              maxy: (y + 1) * tileWorld,
            }, rawBuf, gzBuf, brBuf);
          }
          cached = { jsonBuf: rawBuf, gzBuf, brBuf };
        }

        const ctype = isBin ? 'application/octet-stream' : 'application/json; charset=utf-8';
        const minGzBytes = isBin ? 262144 : 512;
        const hdrs = isClosed
          ? { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' }
          : { 'Cache-Control': 'no-store' };
        if (wantGz) {
          if (!cached.gzBuf && cached.jsonBuf.length >= minGzBytes) {
            cached.gzBuf = zlib.gzipSync(cached.jsonBuf, { level: 1 });
          }
          if (cached.gzBuf) {
            sendBody(req, res, 200, ctype, cached.gzBuf, {
              ...hdrs,
              'Content-Encoding': 'gzip',
              Vary: 'Accept-Encoding',
            }, false);
            return;
          }
        }
        if (wantBr) {
          if (!cached.brBuf && cached.jsonBuf.length >= minGzBytes) {
            cached.brBuf = zlib.brotliCompressSync(cached.jsonBuf, {
              params: {
                [zlib.constants.BROTLI_PARAM_MODE]: isBin ? zlib.constants.BROTLI_MODE_GENERIC : zlib.constants.BROTLI_MODE_TEXT,
                [zlib.constants.BROTLI_PARAM_QUALITY]: 1,
              },
            });
          }
          if (cached.brBuf) {
            sendBody(req, res, 200, ctype, cached.brBuf, {
              ...hdrs,
              'Content-Encoding': 'br',
              Vary: 'Accept-Encoding',
            }, false);
            return;
          }
        }
        sendBody(req, res, 200, ctype, cached.jsonBuf, hdrs, false);
        return;
      }

      const getFaceSnapBuf = async (cid, x, y, span, hero = false) => {
        const canvasRow = await loadedSheet(cid);
        if (!canvasRow) return null;
        const safeSpan = Math.max(1e-4, Math.min(2 ** 28, span));
        const qStep = safeSpan * 0.02; // same grid as the browser's own cache
        const rx = Math.round(x / qStep);
        const ry = Math.round(y / qStep);
        const rs = Math.round(Math.log2(safeSpan) * 8);
        const revKey = `${hero ? 'fsh' : 'fss'}:${canvasRow.rev}`;
        const cached = dbCtx.spatial.getCachedResponse(cid, revKey, rs, rx, ry);
        if (cached) return cached.jsonBuf;
        const rawBuf = asBuffer(faceSnapBytes(dbCtx, canvasRow, x, y, safeSpan, FACE_SNAP_SIZES[hero ? 'hero' : 'side']));
        const half = safeSpan * 0.52;
        dbCtx.spatial.putCachedResponse(cid, revKey, rs, rx, ry, {
          minx: x - half, maxx: x + half, miny: y - half, maxy: y + half,
        }, rawBuf, null, null);
        return rawBuf;
      };

      m = pathname.match(/^\/api\/canvases\/(\d+)\/face-snap$/);
      if (m && method === 'GET') {
        const cid = Number(m[1]);
        const x = Number(url.searchParams.get('x') || 0);
        const y = Number(url.searchParams.get('y') || 0);
        const span = Number(url.searchParams.get('span') || 1024);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(span) || span <= 0) {
          sendJson(req, res, 400, { error: 'Invalid face-snap parameters' });
          return;
        }
        const rawBuf = await getFaceSnapBuf(cid, x, y, span);
        if (!rawBuf) { sendJson(req, res, 404, { error: 'Canvas not found' }); return; }
        sendBody(req, res, 200, 'application/octet-stream', rawBuf, { 'Cache-Control': 'no-store' }, false);
        return;
      }

      if (pathname === '/api/face-batch' && method === 'GET') {
        const qStr = url.searchParams.get('q') || '';
        const parts = qStr.split(',').filter(Boolean).slice(0, 24);
        const entries = [];
        let turnStart = performance.now();
        for (let i = 0; i < parts.length; i++) {
          const segs = parts[i].split(':');
          if (segs.length < 4) continue;
          const cid = Number(segs[0]);
          const x = Number(segs[1]);
          const y = Number(segs[2]);
          const span = Number(segs[3]);
          const key = segs.length >= 5 ? Number(segs[4]) : i;
          if (!Number.isInteger(cid) || cid <= 0 || !Number.isFinite(x) || !Number.isFinite(y)
            || !Number.isFinite(span) || span <= 0 || !Number.isFinite(key)) continue;
          const buf = await getFaceSnapBuf(cid, x, y, span, segs[5] === '1');
          if (performance.now() - turnStart > 3) { await nextTurn(); turnStart = performance.now(); } // let others in between
          if (buf) entries.push({ key: key >>> 0, buf });
        }
        sendBody(req, res, 200, 'application/octet-stream', asBuffer(encodeBinaryBatch(entries)), { 'Cache-Control': 'no-store' }, false);
        return;
      }

      // Strokes of the 3D brush around the point the camera looks at
      m = pathname.match(/^\/api\/canvases\/(\d+)\/space$/);
      if (m && method === 'GET') {
        const sheet = dbCtx.stmts.getCanvasById.get(Number(m[1]));
        const read = (...names) => Object.fromEntries(names.map((k) => [k, Number(url.searchParams.get(k) || NaN)]));
        if (url.searchParams.has('face')) { // all the way through one face instead
          const at = read('face', 'x', 'y', 'r');
          const place = sheet && parseSpaceKey(sheet.face);
          if (!place) { sendJson(req, res, 404, { error: 'Not found' }); return; }
          const faces = place.solid === 'flat' ? 1 : faceCount(place.solid);
          if (!Object.values(at).every(Number.isFinite) || !(at.r > 0) || !Number.isInteger(at.face) || at.face < 0 || at.face >= faces) {
            sendJson(req, res, 400, { error: 'Invalid place' });
            return;
          }
          const { rows, all } = queryFaceCast(dbCtx, sheet, place.solid, at.face, at);
          sendJson(req, res, 200, { strokes: rows.map(formatPublicStroke), all }, { 'Cache-Control': 'no-store' });
          return;
        }
        const at = read('x', 'y', 'z', 'dist');
        if (!Object.values(at).every(Number.isFinite) || !(at.dist > 0)) { sendJson(req, res, 400, { error: 'Invalid place' }); return; }
        if (!sheet || !isSpaceFace(sheet.face)) { sendJson(req, res, 404, { error: 'Not found' }); return; }
        const strokes = querySpace(dbCtx, sheet, at).map(formatPublicStroke);
        sendJson(req, res, 200, { rev: sheet.rev, strokes, complete: strokes.length < SPACE_MAX_STROKES }, { 'Cache-Control': 'no-store' });
        return;
      }

      // Z-Axis strokes on every face of one shape
      m = pathname.match(/^\/api\/canvases\/(\d+)\/dives$/);
      if (m && method === 'GET') {
        const root = getRootCanvasById(dbCtx, Number(m[1]));
        const solid = url.searchParams.get('solid') || '';
        if (!root || (solid !== 'flat' && !SOLIDS.includes(solid))) { sendJson(req, res, 404, { error: 'Not found' }); return; }
        const strokes = queryDives(dbCtx, root.id, solid).map((row) => ({ ...formatPublicStroke(row), face: row.face }));
        sendJson(req, res, 200, { strokes }, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/tile-batch$/);
      if (m && method === 'GET') {
        const cid = Number(m[1]);
        const z = parseIntParam(url.searchParams.get('z') || '');
        if (!Number.isInteger(z) || z < limits.ZOOM_MIN_EXP || z > limits.ZOOM_MAX_EXP) {
          sendJson(req, res, 400, { error: 'Invalid zoom' });
          return;
        }
        const canvasRow = await loadedSheet(cid);
        if (!canvasRow) { sendJson(req, res, 404, { error: 'Canvas not found' }); return; }
        // 21 full tiles is the most whose strokes the two-byte stroke numbers of the answer can count
        const rawTiles = (url.searchParams.get('tiles') || '').split(',').filter(Boolean).slice(0, 21);
        const coords = [];
        for (let i = 0; i < rawTiles.length; i++) {
          const [xs, ys] = rawTiles[i].split(':');
          const tx = parseIntParam(xs);
          const ty = parseIntParam(ys);
          if (Number.isInteger(tx) && Number.isInteger(ty)) coords.push({ x: tx, y: ty });
        }
        if (coords.length === 0) {
          sendJson(req, res, 400, { error: 'No valid tile coordinates' });
          return;
        }
        const batchKey = coords.map((c) => `${c.x}:${c.y}`).join(',');
        const batchRev = `vb3:${canvasRow.rev}`;
        let cachedBatch = dbCtx.spatial.getCachedResponse(cid, batchRev, z, batchKey, 0);
        if (!cachedBatch) {
          const rawBuf = asBuffer(dbCtx.spatial.tileBatch(canvasRow, z, coords, limits));
          const tw = limits.TILE_PX / (2 ** z);
          const xs = coords.map((c) => c.x);
          const ys = coords.map((c) => c.y);
          dbCtx.spatial.putCachedResponse(cid, batchRev, z, batchKey, 0, {
            minx: Math.min(...xs) * tw, maxx: (Math.max(...xs) + 1) * tw, miny: Math.min(...ys) * tw, maxy: (Math.max(...ys) + 1) * tw,
          }, rawBuf, null, null);
          cachedBatch = { jsonBuf: rawBuf };
        }
        sendBody(req, res, 200, 'application/octet-stream', cachedBatch.jsonBuf, { 'Cache-Control': 'no-store' }, false);
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/strokes$/);
      if (m && method === 'POST') {
        const cid = Number(m[1]);
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const painterKey = auth.getOrCreatePainterKey(req, res);
        const user = auth.getAccount(req);
        const wantSign = user && (body?.signArt !== undefined ? Boolean(body.signArt) : Boolean(user.signArt));
        const ipKey = auth.getIpKey(req);
        const isMaster = auth.isMaster(req);
        const repeatKey = typeof body?.key === 'string' && /^[a-z0-9-]{8,40}$/.test(body.key) ? `${sessionId}|${cid}|${body.key}` : null;
        const already = repeatKey ? recentPosts.get(repeatKey) : null;
        if (already) { sendJson(req, res, 201, already); return; }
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
          tellState(dbCtx, events, 'closed', result.scheduledClosed);
        }
        if (result.closedCanvas) {
          tellState(dbCtx, events, 'closed', result.closedCanvas);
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
        const flagRes = safetyMgr.evaluateNeighborhood(sheetId, [{ ...result.bbox, q: result.stroke.q }], {
          allowClear: false, strokeId: result.stroke.id, painterKey,
        });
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
        flagEvents.emitFlags(sheetId, flagRes);
        spaceNews.touched(result.rootId, nowFn());
        if (result.canvas.closingSoon) {
          events.emit(result.rootId, 'status', { canvas: result.canvas });
        }
        const answer = {
          stroke: result.stroke,
          canvasId: sheetId,
          face: result.face,
          me: result.me,
          ...(result.unlocked.length > 0 ? { unlocked: result.unlocked } : {}),
          ...(flagRes.updates.length > 0 ? { flagUpdates: flagRes.updates } : {}),
        };
        rememberPost(repeatKey, answer);
        sendJson(req, res, 201, answer);
        return;
      }

      // The eraser asks which of the marks under it belong to this account
      if (pathname === '/api/strokes/own' && method === 'GET') {
        const ids = (url.searchParams.get('ids') || '').split(',').slice(0, 100).map(Number).filter(Number.isSafeInteger);
        sendJson(req, res, 200, { ids: ownStrokeIds(dbCtx, ids, auth.getAccount(req)?.id ?? null) }, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/strokes\/(\d+)$/);
      if (m && method === 'DELETE') {
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const isMaster = auth.isMaster(req);
        const result = undoStroke(dbCtx, {
          strokeId: Number(m[1]),
          sessionId,
          ipKey: auth.getIpKey(req),
          userId: auth.getAccount(req)?.id ?? null,
          isMaster,
          nowMs: nowFn(),
          limits,
        });
        if (result.scheduledClosed) {
          tellState(dbCtx, events, 'closed', result.scheduledClosed);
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
        spaceNews.touched(result.rootId, nowFn());
        sendJson(req, res, 200, {
          ok: true,
          id: result.id,
          canvasId: result.canvasId,
          face: result.face,
          me: result.me,
        });
        // What is left may be harmless now; nobody has to wait for that check
        await nextTurn();
        const flagRes = safetyMgr.evaluateNeighborhood(result.canvasId, [{ ...result.bbox, q: result.q, id: result.id }]);
        flagEvents.emitFlags(result.canvasId, flagRes);
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/my-drawings$/);
      if (m && method === 'GET') {
        const allowed = mineLimiter.consume(auth.getOrCreateVisitorSession(req, res), auth.getIpKey(req), nowFn());
        if (!allowed.ok) { sendJson(req, res, 429, { error: 'Slow down a moment.', retryAfter: allowed.retryAfter }, { 'Retry-After': String(allowed.retryAfter) }); return; }
        const root = getRootCanvasById(dbCtx, Number(m[1]));
        if (!root) { sendJson(req, res, 404, { error: 'Canvas not found' }); return; }
        const who = { userId: auth.getAccount(req)?.id ?? null, painterKey: auth.getOrCreatePainterKey(req, res) };
        sendJson(req, res, 200, await myDrawings(root, who), { 'Cache-Control': 'no-store' });
        return;
      }

      // An artist's own hidden drawings, and "please look again"
      m = pathname.match(/^\/api\/canvases\/(\d+)\/my-hidden(\/review|\/seen)?$/);
      if (m && (method === 'GET' || method === 'POST')) {
        const cid = Number(m[1]);
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const painterKey = auth.getOrCreatePainterKey(req, res);
        if (method === 'GET' && !m[2]) {
          sendJson(req, res, 200, reviews.listMine(cid, painterKey, sessionId), { 'Cache-Control': 'no-store' });
          return;
        }
        if (method === 'POST' && m[2]) {
          if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return; }
          const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
          const out = m[2] === '/seen'
            ? reviews.markSeen(cid, painterKey, nowFn())
            : reviews.request(cid, body && body.ids, painterKey, sessionId, nowFn());
          sendJson(req, res, 200, out);
          return;
        }
      }

      // "Report a Drawing": the frame around the drawing of the tapped mark, and the report itself
      m = pathname.match(/^\/api\/strokes\/(\d+)\/outline$/);
      if (m && method === 'GET') {
        const allowed = outlineLimiter.consume(auth.getOrCreateVisitorSession(req, res), auth.getIpKey(req), nowFn());
        if (!allowed.ok) { sendJson(req, res, 429, { error: 'Slow down a moment.', retryAfter: allowed.retryAfter }, { 'Retry-After': String(allowed.retryAfter) }); return; }
        sendJson(req, res, 200, drawingReports.outline(Number(m[1])), { 'Cache-Control': 'no-store' });
        return;
      }
      if (pathname === '/api/reports' && method === 'POST') {
        if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return; }
        const report = cleanReport(await readJsonBody(req, limits.BODY_MAX_BYTES));
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const painterKey = auth.getOrCreatePainterKey(req, res);
        const allowed = reportLimiter.consume(sessionId, auth.getIpKey(req), nowFn());
        if (!allowed.ok) {
          sendJson(req, res, 429, { error: 'You have sent many reports. Please try again later.', reason: 'rate', retryAfter: allowed.retryAfter }, { 'Retry-After': String(allowed.retryAfter) });
          return;
        }
        sendJson(req, res, 201, drawingReports.submit(report, { person: auth.getReporterKey(painterKey), net: auth.getReporterKey(`net:${auth.getIpKey(req)}`) }, nowFn()));
        return;
      }

      if (pathname === '/api/events' && method === 'GET') {
        const rawCid = url.searchParams.get('canvas');
        const cid = rawCid && /^\d+$/.test(rawCid) ? Number(rawCid) : null;
        const ipKey = auth.getIpKey(req);
        const painterKey = auth.getOrCreatePainterKey(req, null);
        const sub = events.subscribe(req, res, cid, ipKey, painterKey, () => auth.staffSignIn(req) !== null);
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
        sendJson(req, res, status, { error: msg, ...(status < 500 && err.reason ? { reason: err.reason } : {}) });
      }
    }
  };
}
