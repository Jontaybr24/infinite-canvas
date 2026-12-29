// Master (/admin*) authentication, dashboard API, moderation API, and gated assets.

import {
  closeCanvas,
  listAllCanvases,
  startCanvas,
  updateCanvas,
} from './canvases.js';
import {
  countBySessionOf,
  removeStrokes,
  restoreStrokes,
} from './strokes.js';
import {
  readJsonBody,
  readRawBody,
  resolveSafeFile,
  sendBody,
  sendJson,
  serveStaticFile,
} from './http-utils.js';

function groupByCanvas(items, keyField, pickItem) {
  const byCanvas = new Map();
  for (const item of items) {
    let g = byCanvas.get(item.canvasId);
    if (!g) {
      g = { [keyField]: [], bboxes: [] };
      byCanvas.set(item.canvasId, g);
    }
    g[keyField].push(pickItem(item));
    g.bboxes.push(item.bbox);
  }
  return byCanvas;
}

export function createAdminHandler({ dbCtx, config, auth, events, nowFn, adminDir, maybeCheckSchedule }) {
  const limits = config.limits;

  return async function handleAdmin(req, res, pathname) {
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
          const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/style.css"></head><body class="portal-page"><main class="portal-card"><p class="portal-kicker">Infinite Canvas // Control Deck</p><h1>Sign in</h1><p class="portal-msg">${msg}</p><a class="portal-btn" href="/admin/login">Try again</a></main></body></html>`;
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

    // All other /admin* routes require master cookie -> 404 if logged out.
    if (!auth.isMaster(req)) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    // Every admin write needs same-origin.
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
      const byCanvas = groupByCanvas(resRem.removed, 'ids', (r) => r.id);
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
      const byCanvas = groupByCanvas(resRest.restored, 'strokes', (r) => r.stroke);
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

    // Admin static assets (JS/CSS only for authenticated master).
    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/admin/')) {
      const rel = pathname.slice('/admin/'.length);
      const f = resolveSafeFile(adminDir, rel);
      if (f) {
        serveStaticFile(req, res, f, true);
        return;
      }
    }

    sendJson(req, res, 404, { error: 'Not found' });
  };
}
