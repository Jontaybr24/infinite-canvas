// Safe Mode decisions shared by the master and moderator portals: mark safe, mark not safe for work,
// and answer review requests and reports. The caller has already checked the login and the origin.

import { readJsonBody, sendJson } from './http-utils.js';

export function createModerationApi({ safety, reviews, drawingReports, flagEvents, events, nowFn, limits }) {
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

    let m = path.match(/^\/api\/strokes\/(\d+)\/drawing$/);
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
      const out = drawingReports.decide(Number(m[1]), body && body.decision, body && body.marks, who, nowFn());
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
