// Safe Mode decisions shared by the master and moderator portals: mark safe, mark not safe for work,
// and answer review requests and reports. The caller has already checked the login and the origin.

import { claimsFor } from './claims.js';
import { readJsonBody, sendJson } from './http-utils.js';

export function createModerationApi({ dbCtx, safety, reviews, drawingReports, flagEvents, events, nowFn, limits }) {
  // `path` starts at /api/…; returns true when the request was answered here.
  return async function handle(req, res, path, who) {
    const { method } = req;

    if ((path === '/api/strokes/mark-safe' || path === '/api/strokes/mark-nsfw') && method === 'POST') {
      const body = await readJsonBody(req, limits.ADMIN_BODY_MAX_BYTES);
      const safe = path.endsWith('safe');
      const out = safe
        ? safety.markStrokesSafe(body.canvasId, body.ids)
        : safety.markStrokesNsfw(body.canvasId, body.ids);
      for (const sh of out.bySheet) flagEvents.emitFlags(sh.canvasId, sh);
      sendJson(req, res, 200, { ok: true, ids: out.ids, ...(safe ? { safeIds: out.ids } : {}), rev: out.rev });
      return true;
    }

    // Claimed spaces: moderators can look at all of them and give one back to everybody
    let m = path.match(/^\/api\/canvases\/(\d+)\/claims$/);
    if (m && method === 'GET') {
      const list = claimsFor(dbCtx).list(Number(m[1]));
      sendJson(req, res, 200, { claims: list.map(({ id, solid, x, y, r, owner, guests, createdAt }) => ({ id, solid, x, y, r, owner, guests: guests.length, createdAt })) });
      return true;
    }

    m = path.match(/^\/api\/claims\/(\d+)$/);
    if (m && method === 'DELETE') {
      const claim = claimsFor(dbCtx).byId(Number(m[1]));
      if (claim) claimsFor(dbCtx).release(claim);
      if (claim) events.emit(claim.rootId, 'claims', { gone: claim.id });
      sendJson(req, res, claim ? 200 : 404, claim ? { ok: true } : { error: 'This space does not exist anymore.' });
      return true;
    }

    m = path.match(/^\/api\/strokes\/(\d+)\/drawing$/);
    if (m && method === 'GET') {
      sendJson(req, res, 200, { ids: reviews.findDrawing(Number(m[1])).ids });
      return true;
    }

    m = path.match(/^\/api\/canvases\/(\d+)\/reviews$/);
    if (m && method === 'GET') {
      sendJson(req, res, 200, reviews.listPending(Number(m[1]), nowFn()));
      return true;
    }

    m = path.match(/^\/api\/canvases\/(\d+)\/reports$/);
    if (m && method === 'GET') {
      sendJson(req, res, 200, drawingReports.listPending(Number(m[1]), nowFn()));
      return true;
    }

    m = path.match(/^\/api\/reports\/(\d+)$/);
    if (m && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const out = drawingReports.decide(Number(m[1]), body || {}, who, nowFn());
      for (const sh of out.bySheet) flagEvents.emitFlags(sh.canvasId, sh);
      sendJson(req, res, 200, { ok: true, state: out.state });
      return true;
    }

    m = path.match(/^\/api\/reviews\/(\d+)$/);
    if (m && method === 'POST') {
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const out = reviews.decide(Number(m[1]), body && body.decision, who, nowFn());
      for (const sh of out.bySheet) flagEvents.emitFlags(sh.canvasId, sh, { artists: false });
      events.emitToPainter(out.canvasId, out.painterKey, 'my-flags', {});
      sendJson(req, res, 200, { ok: true, state: out.state });
      return true;
    }
    return false;
  };
}
