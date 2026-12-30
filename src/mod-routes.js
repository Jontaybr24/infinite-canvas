// Moderator (/mod*) authentication, one-time invite onboarding, dashboard, and moderation API.

import fs from 'node:fs';
import { listAllCanvases } from './canvases.js';
import { hashInviteToken, hashPassword } from './auth.js';
import {
  countBySessionOf,
  removeStrokes,
  restoreStrokes,
} from './strokes.js';
import { computeDrawingStats } from './stats.js';
import {
  readJsonBody,
  readRawBody,
  resolveSafeFile,
  sendBody,
  sendJson,
  serveStaticFile,
} from './http-utils.js';

const MOD_ALLOWED_ASSETS = new Set([
  'admin.css',
  'mod.js',
  'mod-hit.js',
  'moderate.js',
  'flagged-panel.js',
  'stats-panel.js',
]);

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

function renderMatrixNotice(title, heading, message, linkHref, linkText) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(title)}</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/css/style.css">
</head>
<body class="neon-auth-page neon-blue matrix-page matrix-blue">
  <canvas id="infinity-bg" class="ascii-infinity-canvas" data-theme="blue" aria-hidden="true"></canvas>
  <main class="neon-auth-card">
    <p class="neon-kicker">Infinite Canvas // Mod Node</p>
    <h1>${escapeHtml(heading)}</h1>
    <p class="matrix-msg">${escapeHtml(message)}</p>
    <a class="neon-btn" href="${escapeHtml(linkHref)}">${escapeHtml(linkText)}</a>
  </main>
  <script type="module" src="/mod/matrix.js"></script>
</body>
</html>`;
}

export function createModHandler({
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

  function serveHtmlReplaced(req, res, filename, replacements) {
    const f = resolveSafeFile(adminDir, filename);
    if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
    let html = fs.readFileSync(f, 'utf8');
    for (const [k, v] of Object.entries(replacements)) {
      html = html.split(k).join(v);
    }
    sendBody(req, res, 200, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), {
      'Cache-Control': 'no-store',
    }, false);
  }

  return async function handleMod(req, res, pathname) {
    if (!auth.masterEnabled) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }
    const method = req.method;

    // Public matrix backdrop script (visual only, no secrets)
    if (pathname === '/mod/matrix.js' && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'matrix.js');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    // Moderator login page (neon blue Matrix)
    if (pathname === '/mod/login' && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'mod-login.html');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    if (pathname === '/mod/login' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      const isForm = ct.startsWith('application/x-www-form-urlencoded');
      let username;
      let password;
      if (isForm) {
        const raw = await readRawBody(req, limits.BODY_MAX_BYTES);
        const params = new URLSearchParams(raw);
        username = params.get('username') ?? '';
        password = params.get('password') ?? '';
      } else {
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        username = body?.username;
        password = body?.password;
      }
      const ipKey = auth.getIpKey(req);
      const result = auth.attemptModLogin(req, res, username, password, ipKey, dbCtx);
      if (!result.ok) {
        const hdrs = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
        if (isForm) {
          const msg = result.status === 429
            ? `Too many attempts. Try again in ${result.retryAfter} s.`
            : 'Invalid moderator username or password.';
          const html = renderMatrixNotice('Mod Sign In', 'Access Denied', msg, '/mod/login', 'Try again');
          sendBody(req, res, result.status, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), hdrs, false);
          return;
        }
        sendJson(req, res, result.status, { error: result.error, retryAfter: result.retryAfter }, hdrs);
        return;
      }
      if (isForm) {
        res.writeHead(303, { Location: '/mod' });
        res.end();
        return;
      }
      sendJson(req, res, 200, { ok: true, moderator: result.moderator });
      return;
    }

    // One-time moderator invite onboarding (/mod/invite/:token)
    let m = pathname.match(/^\/mod\/invite\/([0-9a-f]{32,128})$/i);
    if (m && (method === 'GET' || method === 'HEAD')) {
      const token = m[1];
      const tokenHash = hashInviteToken(token);
      const invite = dbCtx.stmts.getModInvite.get(tokenHash);
      const nowMs = nowFn();
      if (!invite || invite.used_at != null || invite.expires_at <= nowMs) {
        const msg = invite && invite.used_at != null
          ? 'This one-time invite link has already been claimed.'
          : 'This invite link is invalid or has expired.';
        const html = renderMatrixNotice('Invite Unavailable', 'Invite Expired', msg, '/mod/login', 'Go to Mod Login');
        sendBody(req, res, 410, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), { 'Cache-Control': 'no-store' }, false);
        return;
      }
      serveHtmlReplaced(req, res, 'mod-invite.html', {
        '__TOKEN__': escapeHtml(token),
        '__LABEL__': invite.label ? `Invited as: ${escapeHtml(invite.label)}` : 'One-time moderator appointment',
      });
      return;
    }

    if (m && method === 'POST') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
      const ipKey = auth.getIpKey(req);
      const lock = auth.checkAuthLockout(ipKey);
      if (lock.locked) {
        sendJson(req, res, 429, { error: 'Too many attempts', retryAfter: lock.retryAfter }, {
          'Retry-After': String(lock.retryAfter),
        });
        return;
      }
      const token = m[1];
      const tokenHash = hashInviteToken(token);
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      const isForm = ct.startsWith('application/x-www-form-urlencoded');
      let username;
      let password;
      let confirm;
      if (isForm) {
        const raw = await readRawBody(req, limits.BODY_MAX_BYTES);
        const params = new URLSearchParams(raw);
        username = (params.get('username') ?? '').trim();
        password = params.get('password') ?? '';
        confirm = params.get('confirm') ?? password;
      } else {
        const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
        username = typeof body?.username === 'string' ? body.username.trim() : '';
        password = typeof body?.password === 'string' ? body.password : '';
        confirm = typeof body?.confirm === 'string' ? body.confirm : password;
      }

      const failInvite = (status, msg) => {
        if (status === 410) auth.recordAuthFailure(ipKey);
        if (isForm) {
          const backHref = status === 410 ? '/mod/login' : `/mod/invite/${token}`;
          const backLbl = status === 410 ? 'Mod Login' : 'Try again';
          const html = renderMatrixNotice('Invite Setup', 'Cannot Activate', msg, backHref, backLbl);
          sendBody(req, res, status, 'text/html; charset=utf-8', Buffer.from(html, 'utf8'), { 'Cache-Control': 'no-store' }, false);
          return;
        }
        sendJson(req, res, status, { error: msg });
      };

      if (!/^[a-zA-Z0-9_-]{3,32}$/.test(username)) {
        failInvite(400, 'Username must be 3-32 letters, numbers, dashes, or underscores.');
        return;
      }
      if (password.length < 8 || password.length > 128) {
        failInvite(400, 'Password must be 8-128 characters.');
        return;
      }
      if (password !== confirm) {
        failInvite(400, 'Passwords do not match.');
        return;
      }

      const nowMs = nowFn();
      const pwHash = hashPassword(password);
      const outcome = dbCtx.tx(() => {
        const invite = dbCtx.stmts.getModInvite.get(tokenHash);
        if (!invite || invite.used_at != null || invite.expires_at <= nowMs) {
          return { ok: false, status: 410, error: 'This one-time invite link is invalid, used, or expired.' };
        }
        const existing = dbCtx.stmts.getModeratorByUsername.get(username);
        if (existing) {
          return { ok: false, status: 409, error: 'That username is already taken.' };
        }
        const ins = dbCtx.stmts.insertModerator.run(username, pwHash, nowMs);
        const modId = Number(ins.lastInsertRowid);
        const used = dbCtx.stmts.markModInviteUsed.run(nowMs, modId, tokenHash, nowMs);
        if (used.changes === 0) {
          throw Object.assign(new Error('Invite already claimed'), { status: 410 });
        }
        return { ok: true, moderator: { id: modId, username } };
      });

      if (!outcome.ok) {
        failInvite(outcome.status, outcome.error);
        return;
      }

      auth.createModSession(req, res, outcome.moderator);
      if (isForm) {
        res.writeHead(303, { Location: '/mod' });
        res.end();
        return;
      }
      sendJson(req, res, 201, { ok: true, moderator: outcome.moderator });
      return;
    }

    if (pathname === '/mod/logout' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
      const mod = auth.getModerator(req, dbCtx);
      if (!mod && !auth.isMaster(req)) {
        sendJson(req, res, 404, { error: 'Not found' });
        return;
      }
      auth.logoutMod(req, res);
      sendJson(req, res, 200, { ok: true });
      return;
    }

    // Authenticated Moderator (or Master) gate -> 404 when unauthenticated
    const mod = auth.getModerator(req, dbCtx);
    const isMaster = auth.isMaster(req);
    if (!mod && !isMaster) {
      sendJson(req, res, 404, { error: 'Not found' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      if (!auth.checkSameOrigin(req)) {
        sendJson(req, res, 403, { error: 'Origin mismatch' });
        return;
      }
    }

    maybeCheckSchedule();

    if ((pathname === '/mod' || pathname === '/mod/') && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(adminDir, 'mod.html');
      if (!f) { sendJson(req, res, 404, { error: 'Not found' }); return; }
      serveStaticFile(req, res, f, true);
      return;
    }

    m = pathname.match(/^\/mod\/canvas\/(\d+)$/);
    if (m && (method === 'GET' || method === 'HEAD')) {
      serveHtmlReplaced(req, res, 'canvas.html', { '/__BASE__': '/mod' });
      return;
    }

    if (pathname === '/mod/api/overview' && method === 'GET') {
      const nowMs = nowFn();
      const d = new Date(nowMs);
      const startOfDay = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const strokesToday = Number(dbCtx.stmts.countStrokesSince.get(startOfDay)?.cnt || 0);
      const canvases = listAllCanvases(dbCtx, nowMs, limits);
      const openCanvas = canvases.find((c) => c.state === 'open') || null;
      sendJson(req, res, 200, {
        role: mod ? 'moderator' : 'master',
        username: mod ? mod.username : 'Master',
        openCanvas,
        canvases,
        strokesToday,
        serverNow: nowMs,
      });
      return;
    }

    if (pathname === '/mod/api/stats' && method === 'GET') {
      const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const rawCid = u.searchParams.get('canvasId');
      const cid = rawCid && /^\d+$/.test(rawCid) ? Number(rawCid) : null;
      const range = u.searchParams.get('range') || '24h';
      const stats = computeDrawingStats(dbCtx, events, { canvasId: cid, range, nowMs: nowFn() });
      sendJson(req, res, 200, stats);
      return;
    }

    m = pathname.match(/^\/mod\/api\/canvases\/(\d+)\/flagged$/);
    if (m && method === 'GET') {
      const report = flaggedScanner.scanCanvas(Number(m[1]));
      sendJson(req, res, 200, report);
      return;
    }

    m = pathname.match(/^\/mod\/api\/canvases\/(\d+)\/session-count\/(\d+)$/);
    if (m && method === 'GET') {
      const count = countBySessionOf(dbCtx, Number(m[1]), Number(m[2]));
      sendJson(req, res, 200, { count });
      return;
    }

    if (pathname === '/mod/api/strokes/remove' && method === 'POST') {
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

    if (pathname === '/mod/api/strokes/restore' && method === 'POST') {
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

    if (pathname === '/mod/api/strokes/mark-safe' && method === 'POST') {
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

    // Strictly allowlisted gated assets for moderators (never expose master-only admin.js)
    if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/mod/')) {
      const rel = pathname.slice('/mod/'.length);
      if (MOD_ALLOWED_ASSETS.has(rel)) {
        const f = resolveSafeFile(adminDir, rel);
        if (f) {
          serveStaticFile(req, res, f, true);
          return;
        }
      }
    }

    sendJson(req, res, 404, { error: 'Not found' });
  };
}
