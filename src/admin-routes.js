// Master (/master* and legacy /admin*) authentication, dashboard API, moderator invites, moderation API, and gated assets.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { hashInviteToken } from './auth.js';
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
import { computeDrawingStats } from './stats.js';
import { archivePost, createPost, listPublicPosts } from './posts.js';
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

export function createAdminHandler({
  dbCtx,
  config,
  auth,
  events,
  flaggedScanner,
  safety,
  nowFn,
  adminDir,
  maybeCheckSchedule,
}) {
  const limits = config.limits;

  function servePortalHtml(req, res, filename, prefix) {
    const f = resolveSafeFile(adminDir, filename);
    if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
    const html = fs.readFileSync(f, 'utf8').split('/__BASE__').join(prefix);
    sendBody(req, res, 200, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), {
      'Cache-Control': 'no-store',
    }, false);
  }

  return async function handleAdmin(req, res, pathname) {
    if (!auth.masterEnabled) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    const prefix = pathname === '/master' || pathname.startsWith('/master/') ? '/master' : '/admin';
    const sub = pathname.slice(prefix.length) || '/';
    const method = req.method;

    // Public Matrix background animation script for /master/login (visual only, no secrets)
    if (prefix === '/master' && sub === '/matrix.js' && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'matrix.js');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    if (sub === '/login' && (method === 'GET' || method === 'HEAD')) {
      const loginFile = prefix === '/master' ? 'master-login.html' : 'login.html';
      const f = resolveSafeFile(adminDir, loginFile);
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    if (sub === '/login' && method === 'POST') {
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
          const html = prefix === '/master'
            ? `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Master Sign In</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/style.css"></head><body class="neon-auth-page neon-purple matrix-page matrix-purple"><canvas id="infinity-bg" class="ascii-infinity-canvas" data-theme="purple" aria-hidden="true"></canvas><main class="neon-auth-card"><p class="neon-kicker">Infinite Canvas // Master Gate</p><h1>Access Denied</h1><p class="matrix-msg">${msg}</p><a class="neon-btn" href="/master/login">Try again</a></main><script type="module" src="/master/matrix.js"></script></body></html>`
            : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Sign in</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/style.css"></head><body class="neon-auth-page neon-purple"><canvas id="infinity-bg" class="ascii-infinity-canvas" data-theme="purple" aria-hidden="true"></canvas><main class="neon-auth-card"><p class="neon-kicker">Infinite Canvas // Control Deck</p><h1>Sign in</h1><p class="matrix-msg">${msg}</p><a class="neon-btn" href="/admin/login">Try again</a></main><script type="module" src="/js/ascii-infinity.js"></script></body></html>`;
          sendBody(req, res, result.status, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), hdrs, false);
          return;
        }
        sendJson(req, res, result.status, { error: result.error, retryAfter: result.retryAfter }, hdrs);
        return;
      }
      if (isForm) {
        res.writeHead(303, { Location: prefix });
        res.end();
        return;
      }
      sendJson(req, res, 200, { ok: true });
      return;
    }

    if (sub === '/logout' && method === 'POST') {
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

    // All other /master* and /admin* routes require master cookie -> 404 if logged out.
    if (!auth.isMaster(req)) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    // Every master write needs same-origin.
    if (method !== 'GET' && method !== 'HEAD') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
    }

    maybeCheckSchedule();

    if (sub === '/' && (method === 'GET' || method === 'HEAD')) {
      servePortalHtml(req, res, 'index.html', prefix);
      return;
    }

    let m = sub.match(/^\/canvas\/(\d+)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      servePortalHtml(req, res, 'canvas.html', prefix);
      return;
    }

    if (sub === '/api/overview' && method === 'GET') {
      const nowMs = nowFn();
      const d = new Date(nowMs);
      const startOfDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const strokesToday = Number(dbCtx.stmts.countStrokesSince.get(startOfDay)?.cnt || 0);
      const canvases = listAllCanvases(dbCtx, nowMs, limits);
      const openCanvas = canvases.find((c) => c.state === 'open') || null;
      sendJson(req, res, 200, { openCanvas, canvases, strokesToday, serverNow: nowMs });
      return;
    }

    if (sub === '/api/stats' && method === 'GET') {
      const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const rawCid = u.searchParams.get('canvasId');
      const cid = rawCid && /^\d+$/.test(rawCid) ? Number(rawCid) : null;
      const range = u.searchParams.get('range') || '24h';
      const stats = computeDrawingStats(dbCtx, events, { canvasId: cid, range, nowMs: nowFn() });
      sendJson(req, res, 200, stats);
      return;
    }

    // Master-only fresh-visit announcements & What's New patch notes
    if (sub === '/api/posts' && method === 'GET') {
      sendJson(req, res, 200, listPublicPosts(dbCtx));
      return;
    }

    if (sub === '/api/posts' && method === 'POST') {
      const body = await readJsonBody(req, limits.ADMIN_BODY_MAX_BYTES);
      const post = createPost(dbCtx, body, nowFn());
      sendJson(req, res, 201, { post });
      return;
    }

    m = sub.match(/^\/api\/posts\/(\d+)$/);
    if (m && method === 'DELETE') {
      const out = archivePost(dbCtx, Number(m[1]), nowFn());
      sendJson(req, res, 200, out);
      return;
    }

    m = sub.match(/^\/api\/canvases\/(\d+)\/flagged$/);
    if (m && method === 'GET') {
      const report = flaggedScanner.scanCanvas(Number(m[1]));
      sendJson(req, res, 200, report);
      return;
    }

    m = sub.match(/^\/api\/canvases\/(\d+)\/session-count\/(\d+)$/);
    if (m && method === 'GET') {
      const count = countBySessionOf(dbCtx, Number(m[1]), Number(m[2]));
      sendJson(req, res, 200, { count });
      return;
    }

    if (sub === '/api/canvases' && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const { canvas, closedCanvas } = startCanvas(dbCtx, body, nowFn(), config);
      if (closedCanvas) events.emit(closedCanvas.id, 'closed', { canvas: closedCanvas });
      events.broadcast('started', { canvas });
      sendJson(req, res, 201, { canvas, closedCanvas });
      return;
    }

    m = sub.match(/^\/api\/canvases\/(\d+)$/);
    if (m && method === 'PATCH') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const canvas = updateCanvas(dbCtx, Number(m[1]), body, nowFn(), limits);
      events.emit(canvas.id, 'status', { canvas });
      sendJson(req, res, 200, { canvas });
      return;
    }

    m = sub.match(/^\/api\/canvases\/(\d+)\/close$/);
    if (m && method === 'POST') {
      await readJsonBody(req, limits.BODY_MAX_BYTES);
      const resClose = closeCanvas(dbCtx, Number(m[1]), 'master', nowFn(), limits);
      if (!resClose.alreadyClosed) {
        events.emit(resClose.canvas.id, 'closed', { canvas: resClose.canvas });
      }
      sendJson(req, res, 200, { canvas: resClose.canvas });
      return;
    }

    // Master-only moderator appointment & management
    if (sub === '/api/moderators' && method === 'GET') {
      const nowMs = nowFn();
      const moderators = dbCtx.stmts.listModerators.all().map((r) => ({
        id: r.id,
        username: r.username,
        createdAt: r.created_at,
        revokedAt: r.revoked_at,
      }));
      const invites = dbCtx.stmts.listActiveModInvites.all(nowMs).map((r) => ({
        tokenHash: r.token_hash,
        label: r.label,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
      }));
      sendJson(req, res, 200, { moderators, invites });
      return;
    }

    if (sub === '/api/moderators/invite' && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 64) : '';
      const rawHrs = Number(body?.expiresInHours);
      const hours = Number.isFinite(rawHrs) && rawHrs >= 1 && rawHrs <= 168 ? rawHrs : 24;
      const nowMs = nowFn();
      const expiresAt = nowMs + Math.round(hours * 3600_000);
      const token = crypto.randomBytes(24).toString('hex');
      const tokenHash = hashInviteToken(token);
      dbCtx.stmts.insertModInvite.run(tokenHash, label, nowMs, expiresAt);
      sendJson(req, res, 201, {
        token,
        tokenHash,
        label,
        expiresAt,
        invitePath: `/mod/invite/${token}`,
      });
      return;
    }

    m = sub.match(/^\/api\/moderators\/invites\/([0-9a-f]{64})\/cancel$/);
    if (m && method === 'POST') {
      await readJsonBody(req, limits.BODY_MAX_BYTES);
      dbCtx.stmts.deleteModInvite.run(m[1]);
      sendJson(req, res, 200, { ok: true });
      return;
    }

    m = sub.match(/^\/api\/moderators\/(\d+)\/revoke$/);
    if (m && method === 'POST') {
      await readJsonBody(req, limits.BODY_MAX_BYTES);
      const modId = Number(m[1]);
      dbCtx.stmts.revokeModerator.run(nowFn(), modId);
      auth.revokeModSessions(modId);
      sendJson(req, res, 200, { ok: true, id: modId });
      return;
    }

    if (sub === '/api/strokes/remove' && method === 'POST') {
      const body = await readJsonBody(req, limits.ADMIN_BODY_MAX_BYTES);
      const resRem = removeStrokes(dbCtx, {
        ids: body.ids,
        canvasId: body.canvasId,
        bySessionOf: body.bySessionOf,
        nowMs: nowFn(),
        limits,
      });
      const byCanvas = groupByCanvas(resRem.removed, 'ids', (r) => r.id);
      const seedsByCanvas = new Map();
      for (const r of resRem.removed) {
        let list = seedsByCanvas.get(r.canvasId);
        if (!list) { list = []; seedsByCanvas.set(r.canvasId, list); }
        list.push({ ...r.bbox, q: r.q });
      }
      const rootMap = new Map(resRem.canvases.map((c) => [c.id, c]));
      for (const sh of resRem.sheets) {
        const g = byCanvas.get(sh.id);
        const rootC = rootMap.get(sh.rootId);
        if (g) {
          events.emit(sh.id, 'remove', {
            ids: g.ids,
            bboxes: g.bboxes,
            rev: sh.rev,
            bytes: rootC ? rootC.bytes : sh.bytes,
            strokeCount: rootC ? rootC.strokeCount : sh.strokeCount,
          });
        }
        if (safety && seedsByCanvas.has(sh.id)) {
          const flagRes = safety.evaluateNeighborhood(sh.id, seedsByCanvas.get(sh.id));
          if (flagRes.updates.length > 0) {
            events.emit(sh.id, 'flags', { updates: flagRes.updates, bboxes: flagRes.bboxes, rev: flagRes.rev });
          }
        }
      }
      sendJson(req, res, 200, { removed: resRem.removed.map((r) => r.id), canvases: resRem.canvases });
      return;
    }

    if (sub === '/api/strokes/restore' && method === 'POST') {
      const body = await readJsonBody(req, limits.ADMIN_BODY_MAX_BYTES);
      const resRest = restoreStrokes(dbCtx, { ids: body.ids, nowMs: nowFn(), limits });
      const byCanvas = groupByCanvas(resRest.restored, 'strokes', (r) => r.stroke);
      const seedsByCanvas = new Map();
      for (const r of resRest.restored) {
        let list = seedsByCanvas.get(r.canvasId);
        if (!list) { list = []; seedsByCanvas.set(r.canvasId, list); }
        list.push({ ...r.bbox, q: r.q });
      }
      const rootMap = new Map(resRest.canvases.map((c) => [c.id, c]));
      for (const sh of resRest.sheets) {
        const g = byCanvas.get(sh.id);
        const rootC = rootMap.get(sh.rootId);
        if (g) {
          events.emit(sh.id, 'restore', {
            strokes: g.strokes,
            bboxes: g.bboxes,
            rev: sh.rev,
            bytes: rootC ? rootC.bytes : sh.bytes,
            strokeCount: rootC ? rootC.strokeCount : sh.strokeCount,
          });
        }
        if (safety && seedsByCanvas.has(sh.id)) {
          const flagRes = safety.evaluateNeighborhood(sh.id, seedsByCanvas.get(sh.id));
          if (flagRes.updates.length > 0) {
            events.emit(sh.id, 'flags', { updates: flagRes.updates, bboxes: flagRes.bboxes, rev: flagRes.rev });
          }
        }
      }
      sendJson(req, res, 200, {
        restored: resRest.restored.map((r) => r.stroke.id),
        canvases: resRest.canvases,
      });
      return;
    }

    if (sub === '/api/strokes/mark-safe' && method === 'POST') {
      const body = await readJsonBody(req, limits.ADMIN_BODY_MAX_BYTES);
      const safeRes = safety.markStrokesSafe(body.canvasId, body.ids);
      for (const sh of safeRes.bySheet) {
        if (sh.updates.length > 0) {
          events.emit(sh.canvasId, 'flags', {
            updates: sh.updates,
            bboxes: sh.bboxes,
            rev: sh.rev,
          });
        }
      }
      sendJson(req, res, 200, { ok: true, safeIds: safeRes.safeIds, rev: safeRes.rev });
      return;
    }

    // Master static assets (JS/CSS only for authenticated master).
    if ((method === 'GET' || method === 'HEAD') && sub.length > 1) {
      const rel = sub.slice(1);
      const f = resolveSafeFile(adminDir, rel);
      if (f) {
        serveStaticFile(req, res, f, true);
        return;
      }
    }

    sendJson(req, res, 404, { error: 'Not found' });
  };
}
