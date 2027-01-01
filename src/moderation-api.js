// Safe Mode decisions shared by the master and moderator portals: mark safe, mark not safe for work,
// and answer review requests and reports. The caller has already checked the login and the origin.

import { spacesFor } from './spaces.js';
import { readJsonBody, sendJson } from './http-utils.js';

export function createModerationApi({ dbCtx, safety, reviews, drawings, drawingReports, flagEvents, events, spaceNews, nowFn, limits }) {
  const spaces = spacesFor(dbCtx);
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

    // Spaces: moderators can look at all of them, take one off its place, or delete one
    let m = path.match(/^\/api\/canvases\/(\d+)\/spaces$/);
    if (m && method === 'GET') {
      const list = spaces.all(Number(m[1]));
      const { used, max } = spaces.room.of(Number(m[1]), null, limits, nowFn());
      sendJson(req, res, 200, { used, max, spaces: list.map((s) => ({ ...spaces.publicSpace(s), members: spaces.members(s).length, createdAt: s.createdAt, way: spaces.chain(s).slice(0, -1).map(spaces.nameOf) })) });
      return true;
    }

    m = path.match(/^\/api\/spaces\/(\d+)(\/out)?$/);
    if (m && method === (m[2] ? 'POST' : 'DELETE')) {
      const space = spaces.byId(Number(m[1]));
      const found = space && space.removedAt === null;
      const within = found && !m[2] ? spaces.list(space.homeId) : []; // this cannot be undone, so they go back to their owners now
      for (const s of within) spaceNews.changed(spaces.sendOut(s), s);
      if (found) spaceNews.changed(m[2] ? spaces.sendOut(space) : spaces.release(space, nowFn(), true), space);
      sendJson(req, res, found ? 200 : 404, found ? { ok: true } : { error: 'This space does not exist anymore.' });
      return true;
    }

    m = path.match(/^\/api\/strokes\/(\d+)\/drawing$/);
    if (m && method === 'GET') {
      const { ids } = drawings.find(Number(m[1]));
      sendJson(req, res, 200, { ids: ids.drawing, part: ids.part });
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
