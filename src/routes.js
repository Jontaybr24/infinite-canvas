// HTTP routing, static file serving, security headers, and gzip compression.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getBudgetSnapshot } from './budget.js';
import {
  checkScheduledClose,
  closeCanvas,
  formatCanvas,
  getCanvasById,
  getLatestCanvas,
  listAllCanvases,
  listClosedCanvases,
  startCanvas,
  updateCanvas,
} from './canvases.js';
import {
  addStroke,
  countBySessionOf,
  queryTile,
  removeStrokes,
  restoreStrokes,
  undoStroke,
} from './strokes.js';

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);

function setBaseHeaders(res, isAdminRoute) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (isAdminRoute) {
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Cache-Control', 'no-store');
  }
}

function acceptsGzip(req) {
  const ae = req.headers['accept-encoding'];
  return typeof ae === 'string' && /\bgzip\b/i.test(ae);
}

function sendBody(req, res, status, contentType, bodyBuf, extraHeaders = {}, compress = true) {
  const headers = { 'Content-Type': contentType, ...extraHeaders };
  let out = bodyBuf;
  if (compress && out.length >= 512 && acceptsGzip(req)) {
    out = zlib.gzipSync(out);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = out.length;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') res.end();
  else res.end(out);
}

function sendJson(req, res, status, obj, extraHeaders = {}) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  sendBody(req, res, status, 'application/json; charset=utf-8', buf, extraHeaders, true);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        const err = new Error('Request body too large');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

async function readJsonBody(req, maxBytes) {
  const ct = req.headers['content-type'];
  if (typeof ct !== 'string' || !ct.toLowerCase().startsWith('application/json')) {
    const err = new Error('Content-Type must be application/json');
    err.status = 415;
    throw err;
  }
  const text = await readRawBody(req, maxBytes);
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error('Invalid JSON');
    err.status = 400;
    throw err;
  }
}

function resolveSafeFile(rootDir, relPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const clean = decoded.replace(/^\/+/, '');
  const root = path.resolve(rootDir);
  const full = path.resolve(root, clean);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const realFull = fs.realpathSync(full);
    if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) return null;
    const st = fs.statSync(realFull);
    if (!st.isFile()) return null;
    return realFull;
  } catch {
    return null;
  }
}

function serveStaticFile(req, res, filePath, isAdminRoute) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const buf = fs.readFileSync(filePath);
  const extra = isAdminRoute ? {} : { 'Cache-Control': 'no-cache' };
  sendBody(req, res, 200, contentType, buf, extra, COMPRESSIBLE.has(ext));
}

function parseIntParam(raw) {
  if (!/^-?\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

export function createRouter({ dbCtx, config, auth, events, rateLimiter, nowFn, rootDir }) {
  const publicDir = path.join(rootDir, 'public');
  const adminDir = path.join(rootDir, 'admin');
  const limits = config.limits;

  function maybeCheckSchedule() {
    const closed = checkScheduledClose(dbCtx, nowFn(), limits);
    if (closed) events.emit(closed.id, 'closed', { canvas: closed });
    return closed;
  }

  async function handleAdmin(req, res, pathname) {
    if (!auth.masterEnabled) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    const method = req.method;
    if (pathname === '/admin/login' && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'login.html');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    if (pathname === '/admin/login' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      let password;
      const isForm = ct.startsWith('application/x-www-form-urlencoded');
      if (isForm) {
        const raw = await readRawBody(req, limits.BODY_MAX_BYTES);
        password = new URLSearchParams(raw).get('password') ?? '';
      } else {
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        password = body?.password;
      }
      const ipKey = auth.getIpKey(req);
      const result = auth.attemptMasterLogin(req, res, password, ipKey);
      if (!result.ok) {
        const hdrs = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
        if (isForm) {
          const msg = result.status === 429
            ? `Too many attempts. Try again in ${result.retryAfter} s.`
            : 'Wrong password.';
          const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title><link rel="stylesheet" href="/css/style.css"></head><body class="gallery-page"><main class="gallery-main"><h1>Sign in</h1><p>${msg}</p><p><a href="/admin/login">Back</a></p></main></body></html>`;
          sendBody(req, res, result.status, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), hdrs, false);
          return;
        }
        sendJson(req, res, result.status, { error: result.error, retryAfter: result.retryAfter }, hdrs);
        return;
      }
      if (isForm) {
        res.writeHead(303, { Location: '/admin' });
        res.end();
        return;
      }
      sendJson(req, res, 200, { ok: true });
      return;
    }

    if (pathname === '/admin/logout' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
      if (!auth.isMaster(req)) {
        sendJson(req, res, 404, { error: 'Not found' });
        return;
      }
      auth.logoutMaster(req, res);
      sendJson(req, res, 200, { ok: true });
      return;
    }

    // All other /admin* routes require master cookie -> 404 if logged out!
    if (!auth.isMaster(req)) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    // Every admin write needs same-origin
    if (method !== 'GET' && method !== 'HEAD') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
    }

    maybeCheckSchedule();

    if ((pathname === '/admin' || pathname === '/admin/') && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'index.html');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    let m = pathname.match(/^\/admin\/canvas\/(\d+)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'canvas.html');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    if (pathname === '/admin/api/overview' && method === 'GET') {
      const nowMs = nowFn();
      const d = new Date(nowMs);
      const startOfDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const strokesToday = Number(dbCtx.stmts.countStrokesSince.get(startOfDay)?.cnt || 0);
      const canvases = listAllCanvases(dbCtx, nowMs, limits);
      const openCanvas = canvases.find((c) => c.state === 'open') || null;
      sendJson(req, res, 200, { openCanvas, canvases, strokesToday, serverNow: nowMs });
      return;
    }

    m = pathname.match(/^\/admin\/api\/canvases\/(\d+)\/session-count\/(\d+)$/);
    if (m && method === 'GET') {
      const count = countBySessionOf(dbCtx, Number(m[1]), Number(m[2]));
      sendJson(req, res, 200, { count });
      return;
    }

    if (pathname === '/admin/api/canvases' && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const { canvas, closedCanvas } = startCanvas(dbCtx, body, nowFn(), config);
      if (closedCanvas) events.emit(closedCanvas.id, 'closed', { canvas: closedCanvas });
      events.broadcast('started', { canvas });
      sendJson(req, res, 201, { canvas, closedCanvas });
      return;
    }

    m = pathname.match(/^\/admin\/api\/canvases\/(\d+)$/);
    if (m && method === 'PATCH') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const canvas = updateCanvas(dbCtx, Number(m[1]), body, nowFn(), limits);
      events.emit(canvas.id, 'status', { canvas });
      sendJson(req, res, 200, { canvas });
      return;
    }

    m = pathname.match(/^\/admin\/api\/canvases\/(\d+)\/close$/);
    if (m && method === 'POST') {
      await readJsonBody(req, limits.BODY_MAX_BYTES);
      const resClose = closeCanvas(dbCtx, Number(m[1]), 'master', nowFn(), limits);
      if (!resClose.alreadyClosed) {
        events.emit(resClose.canvas.id, 'closed', { canvas: resClose.canvas });
      }
      sendJson(req, res, 200, { canvas: resClose.canvas });
      return;
    }

    if (pathname === '/admin/api/strokes/remove' && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const resRem = removeStrokes(dbCtx, {
        ids: body.ids,
        canvasId: body.canvasId,
        bySessionOf: body.bySessionOf,
        nowMs: nowFn(),
        limits,
      });
      const byCanvas = new Map();
      for (const item of resRem.removed) {
        let g = byCanvas.get(item.canvasId);
        if (!g) { g = { ids: [], bboxes: [] }; byCanvas.set(item.canvasId, g); }
        g.ids.push(item.id);
        g.bboxes.push(item.bbox);
      }
      for (const c of resRem.canvases) {
        const g = byCanvas.get(c.id);
        if (g) {
          events.emit(c.id, 'remove', {
            ids: g.ids,
            bboxes: g.bboxes,
            rev: c.rev,
            bytes: c.bytes,
            strokeCount: c.strokeCount,
          });
        }
      }
      sendJson(req, res, 200, { removed: resRem.removed.map((r) => r.id), canvases: resRem.canvases });
      return;
    }

    if (pathname === '/admin/api/strokes/restore' && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const resRest = restoreStrokes(dbCtx, { ids: body.ids, nowMs: nowFn(), limits });
      const byCanvas = new Map();
      for (const item of resRest.restored) {
        let g = byCanvas.get(item.canvasId);
        if (!g) { g = { strokes: [], bboxes: [] }; byCanvas.set(item.canvasId, g); }
        g.strokes.push(item.stroke);
        g.bboxes.push(item.bbox);
      }
      for (const c of resRest.canvases) {
        const g = byCanvas.get(c.id);
        if (g) {
          events.emit(c.id, 'restore', {
            strokes: g.strokes,
            bboxes: g.bboxes,
            rev: c.rev,
            bytes: c.bytes,
            strokeCount: c.strokeCount,
          });
        }
      }
      sendJson(req, res, 200, {
        restored: resRest.restored.map((r) => r.stroke.id),
        canvases: resRest.canvases,
      });
      return;
    }

    // Admin static assets (JS/CSS only for authenticated master)
    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/admin/')) {
      const rel = pathname.slice('/admin/'.length);
      const f = resolveSafeFile(adminDir, rel);
      if (f) {
        serveStaticFile(req, res, f, true);
        return;
      }
    }

    sendJson(req, res, 404, { error: 'Not found' });
  }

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
    const isAdminRoute = pathname === '/admin' || pathname.startsWith('/admin/');
    setBaseHeaders(res, isAdminRoute);

    try {
      if (isAdminRoute) {
        await handleAdmin(req, res, pathname);
        return;
      }

      const method = req.method;

      // Public API
      if (pathname === '/api/state' && method === 'GET') {
        maybeCheckSchedule();
        const nowMs = nowFn();
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const ipKey = auth.getIpKey(req);
        const isMaster = auth.isMaster(req);
        const row = getLatestCanvas(dbCtx);
        const canvas = formatCanvas(row, nowMs, limits);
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

      let m = pathname.match(/^\/api\/canvases\/(\d+)$/);
      if (m && method === 'GET') {
        maybeCheckSchedule();
        const row = getCanvasById(dbCtx, Number(m[1]));
        if (!row) { sendJson(req, res, 404, { error: 'Canvas not found' }); return; }
        sendJson(req, res, 200, { canvas: formatCanvas(row, nowFn(), limits) }, { 'Cache-Control': 'no-store' });
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/tiles\/(-?\d+)\/(-?\d+)\/(-?\d+)$/);
      if (m && (method === 'GET' || method === 'HEAD')) {
        const cid = Number(m[1]);
        const z = parseIntParam(m[2]);
        const x = parseIntParam(m[3]);
        const y = parseIntParam(m[4]);
        const tile = queryTile(dbCtx, cid, z, x, y, limits);
        if (tile.state === 'closed') {
          const etag = `W/"c${cid}-r${tile.rev}-z${z}-${x}-${y}"`;
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' });
            res.end();
            return;
          }
          sendJson(req, res, 200, { rev: tile.rev, strokes: tile.strokes }, {
            ETag: etag,
            'Cache-Control': 'public, max-age=0, must-revalidate',
          });
        } else {
          sendJson(req, res, 200, { rev: tile.rev, strokes: tile.strokes }, {
            'Cache-Control': 'no-store',
          });
        }
        return;
      }

      m = pathname.match(/^\/api\/canvases\/(\d+)\/strokes$/);
      if (m && method === 'POST') {
        const cid = Number(m[1]);
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const ipKey = auth.getIpKey(req);
        const isMaster = auth.isMaster(req);
        const result = addStroke(dbCtx, {
          canvasId: cid,
          sessionId,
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
        events.emit(cid, 'stroke', {
          stroke: result.stroke,
          bbox: result.bbox,
          bytes: result.canvas.bytes,
          strokeCount: result.canvas.strokeCount,
          fillRatio: result.canvas.fillRatio,
        });
        if (result.canvas.closingSoon) {
          events.emit(cid, 'status', { canvas: result.canvas });
        }
        sendJson(req, res, 201, { stroke: result.stroke, me: result.me });
        return;
      }

      m = pathname.match(/^\/api\/strokes\/(\d+)$/);
      if (m && method === 'DELETE') {
        const sessionId = auth.getOrCreateVisitorSession(req, res);
        const result = undoStroke(dbCtx, {
          strokeId: Number(m[1]),
          sessionId,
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
          rev: result.canvas.rev,
          bytes: result.canvas.bytes,
          strokeCount: result.canvas.strokeCount,
        });
        sendJson(req, res, 200, { ok: true, id: result.id });
        return;
      }

      if (pathname === '/api/events' && method === 'GET') {
        const rawCid = url.searchParams.get('canvas');
        const cid = rawCid && /^\d+$/.test(rawCid) ? Number(rawCid) : null;
        const ipKey = auth.getIpKey(req);
        const sub = events.subscribe(req, res, cid, ipKey);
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
        if (pathname === '/') {
          const f = resolveSafeFile(publicDir, 'index.html');
          if (f) { serveStaticFile(req, res, f, false); return; }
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
