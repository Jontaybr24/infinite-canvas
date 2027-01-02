// The one sign-in page (/login), optional artist accounts (/api/me, /api/auth/*) and bookmarks (/api/bookmarks).

import { SOLIDS, faceCount } from '../public/shared/solids.js';
import { hashPassword } from './auth.js';
import { getRootCanvasById } from './canvases.js';
import { isNameTaken } from './master-init.js';
import { displayNameProblem, isReservedName } from './names.js';
import { readJsonBody, resolveSafeFile, sendJson, serveStaticFile } from './http-utils.js';

const MAX_BOOKMARKS_PER_USER = 100;
const MAX_SIGNUPS = 30; // new accounts from one network in 15 minutes: a school class

function formatBookmark(r) {
  return {
    id: r.id,
    canvasId: r.canvas_id,
    canvasTitle: r.canvas_title,
    ...(r.main_id === null ? {} : { mainId: r.main_id }), // it is in a space of that canvas
    canvasState: r.canvas_state,
    solid: r.solid || 'flat',
    face: r.face || 0,
    x: r.x,
    y: r.y,
    z: r.z,
    label: r.label,
    createdAt: r.created_at,
  };
}

export function createUserHandler({ dbCtx, config, auth, nowFn, publicDir, reportNews }) {
  const limits = config.limits;

  return async function handleUserRoute(req, res, pathname) {
    const method = req.method;

    if ((pathname === '/login' || pathname === '/signup') && (method === 'GET' || method === 'HEAD')) {
      const f = resolveSafeFile(publicDir, 'login.html');
      if (f) { serveStaticFile(req, res, f, true); return true; }
      return false;
    }

    if (pathname === '/api/notify' && (method === 'POST' || method === 'DELETE')) {
      await reportNews.handle(req, res);
      return true;
    }

    if (pathname === '/api/me' && method === 'GET') {
      auth.keepSignedIn(req, res); // every page asks this when it opens
      const staff = auth.getStaff(req);
      sendJson(req, res, 200, { user: auth.getUser(req), ...(staff ? { staff: { ...staff, ...reportNews.forStaff(req, staff) } } : {}) }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      const ipKey = auth.getIpKey(req);
      const lock = auth.checkAuthLockout(ipKey, 'register', MAX_SIGNUPS);
      if (lock.locked) {
        sendJson(req, res, 429, { error: 'Too many attempts', retryAfter: lock.retryAfter }, { 'Retry-After': String(lock.retryAfter) });
        return true;
      }
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const rawDisplay = typeof body?.displayName === 'string' ? body.displayName.trim() : '';
      const displayName = rawDisplay || username;
      const password = typeof body?.password === 'string' ? body.password : '';
      const signArt = body?.signArt !== undefined ? Boolean(body.signArt) : true;

      if (!/^[a-zA-Z0-9_-]{3,24}$/.test(username)) {
        sendJson(req, res, 400, { error: 'Username must be 3-24 letters, numbers, dashes, or underscores.' });
        return true;
      }
      if (isReservedName(username)) {
        sendJson(req, res, 409, { error: 'That username is already taken.' });
        return true;
      }
      const nameProblem = displayNameProblem(displayName);
      if (nameProblem) { sendJson(req, res, 400, { error: nameProblem }); return true; }
      if (password.length < 8 || password.length > 128) {
        sendJson(req, res, 400, { error: 'Password must be 8-128 characters.' });
        return true;
      }

      const nowMs = nowFn();
      auth.recordAuthFailure(ipKey, 'register');
      const pwHash = await hashPassword(password);
      const created = dbCtx.tx(() => {
        if (isNameTaken(dbCtx, username)) {
          return { ok: false, status: 409, error: 'That username is already taken.' };
        }
        const ins = dbCtx.stmts.insertUser.run(username, displayName, pwHash, signArt ? 1 : 0, nowMs);
        const row = dbCtx.stmts.getUserById.get(Number(ins.lastInsertRowid));
        return { ok: true, row };
      });
      if (!created.ok) {
        sendJson(req, res, created.status, { error: created.error });
        return true;
      }
      auth.createUserSession(req, res, created.row);
      sendJson(req, res, 201, { user: auth.formatPublicUser(created.row) }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const ipKey = auth.getIpKey(req);
      const result = await auth.signIn(req, res, body?.username, body?.password, ipKey);
      if (!result.ok) {
        const hdrs = result.retryAfter ? { 'Retry-After': String(result.retryAfter) } : {};
        sendJson(req, res, result.status, { error: result.error, retryAfter: result.retryAfter }, hdrs);
        return true;
      }
      const home = { master: '/master', mod: '/mod' }[result.kind];
      sendJson(req, res, 200, { user: result.user || null, ...(home ? { home } : {}) }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      auth.logoutUser(req, res);
      sendJson(req, res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/me' && method === 'PATCH') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      const user = auth.getUser(req);
      if (!user) { sendJson(req, res, 401, { error: 'Sign in required' }); return true; }
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const nextName = typeof body?.displayName === 'string' ? body.displayName.trim() : user.displayName;
      const nextSign = body?.signArt !== undefined ? Boolean(body.signArt) : user.signArt;
      const nameProblem = displayNameProblem(nextName);
      if (nameProblem) { sendJson(req, res, 400, { error: nameProblem }); return true; }
      dbCtx.stmts.updateUserProfile.run(nextName, nextSign ? 1 : 0, user.id);
      const updated = auth.getUser(req);
      sendJson(req, res, 200, { user: updated }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/bookmarks' && method === 'GET') {
      const user = auth.getAccount(req);
      if (!user) { sendJson(req, res, 401, { error: 'Sign in required' }); return true; }
      const rows = dbCtx.stmts.listUserBookmarks.all(user.id);
      sendJson(req, res, 200, { bookmarks: rows.map(formatBookmark) }, { 'Cache-Control': 'no-store' });
      return true;
    }

    if (pathname === '/api/bookmarks' && method === 'POST') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      const user = auth.getAccount(req, true);
      if (!user) { sendJson(req, res, 401, { error: 'Sign in required' }); return true; }
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const canvasId = Number(body?.canvasId);
      const root = Number.isInteger(canvasId) ? getRootCanvasById(dbCtx, canvasId) : null;
      if (!root) { sendJson(req, res, 404, { error: 'Canvas not found' }); return true; }

      const cnt = Number(dbCtx.stmts.countUserBookmarks.get(user.id)?.cnt || 0);
      if (cnt >= MAX_BOOKMARKS_PER_USER) {
        sendJson(req, res, 409, { error: 'Bookmark limit reached (100 max).' });
        return true;
      }

      const rawSolid = typeof body?.solid === 'string' && SOLIDS.includes(body.solid) ? body.solid : 'flat';
      const rawFace = Number(body?.face);
      const face = rawSolid !== 'flat' && Number.isInteger(rawFace) && rawFace >= 0 && rawFace < faceCount(rawSolid) ? rawFace : 0;
      const x = Number(body?.x);
      const y = Number(body?.y);
      const z = Number(body?.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        sendJson(req, res, 400, { error: 'Invalid coordinates' });
        return true;
      }
      const cleanZ = Math.max(limits.ZOOM_MIN_EXP, Math.min(limits.ZOOM_MAX_EXP, z));
      const rawLabel = typeof body?.label === 'string' ? body.label.trim().slice(0, 64) : '';
      const label = rawLabel || `${root.title} (${Math.round(x)}, ${Math.round(y)})`;

      const ins = dbCtx.stmts.insertBookmark.run(user.id, root.id, rawSolid, face, x, y, cleanZ, label, nowFn());
      const rows = dbCtx.stmts.listUserBookmarks.all(user.id);
      const created = rows.find((r) => r.id === Number(ins.lastInsertRowid));
      sendJson(req, res, 201, { bookmark: created ? formatBookmark(created) : null }, { 'Cache-Control': 'no-store' });
      return true;
    }

    const bm = pathname.match(/^\/api\/bookmarks\/(\d+)$/);
    if (bm && method === 'DELETE') {
      if (!auth.checkSameOrigin(req)) { sendJson(req, res, 403, { error: 'Origin mismatch' }); return true; }
      const user = auth.getAccount(req);
      if (!user) { sendJson(req, res, 401, { error: 'Sign in required' }); return true; }
      const chg = dbCtx.stmts.deleteBookmark.run(Number(bm[1]), user.id);
      if (chg.changes === 0) { sendJson(req, res, 404, { error: 'Bookmark not found' }); return true; }
      sendJson(req, res, 200, { ok: true, id: Number(bm[1]) });
      return true;
    }

    return false;
  };
}
