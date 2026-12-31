// "Please look again": artists see which of their own drawings Safe Mode hides and can ask for a
// review; any moderator (or the master) then shows the drawing again or keeps it hidden.

import { getRootCanvasById, resolveRootId } from './canvases.js';
import { describeGroup, groupFlaggedRows } from './flagged.js';
import { attachViews, isSpaceFace } from './space-strokes.js';

const MAX_PENDING_PER_ARTIST = 20;
const MAX_IDS = 400;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function cleanIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS) throw fail(400, 'Expected 1 to 400 stroke ids');
  const out = [...new Set(ids.map(Number))];
  if (!out.every((id) => Number.isInteger(id) && id > 0)) throw fail(400, 'Invalid stroke id');
  return out;
}

export function createFlagReviews(dbCtx, safety, limits) {
  const { stmts } = dbCtx;

  function rootOf(canvasId) {
    const row = getRootCanvasById(dbCtx, Number(canvasId));
    if (!row) throw fail(404, 'Canvas not found');
    return row;
  }

  // What one artist may know: only their own drawings, and never why or by whom they were hidden.
  function listMine(canvasId, painterKey, sessionId) {
    const root = rootOf(canvasId);
    if (!painterKey && !sessionId) return { drawings: [], answers: [] };
    const rows = stmts.listOwnFlaggedStrokes.all(root.id, root.id, painterKey || '', sessionId || '');
    const reviews = painterKey ? stmts.listOwnReviews.all(painterKey, root.id) : [];
    const stateOf = new Map();
    for (const rv of reviews.slice().reverse()) {
      if (rv.state !== 'pending' && rv.state !== 'denied') continue;
      for (const id of JSON.parse(rv.stroke_ids)) stateOf.set(id, rv.state);
    }
    const bySheet = new Map();
    for (const r of rows) {
      if (!bySheet.has(r.canvas_id)) bySheet.set(r.canvas_id, []);
      bySheet.get(r.canvas_id).push(r);
    }
    const drawings = [];
    for (const [sheetId, list] of bySheet) {
      const sheet = stmts.getCanvasById.get(sheetId);
      for (const g of groupFlaggedRows(attachViews(dbCtx, list, sheet.face))) {
        const d = describeGroup(sheet, g, limits);
        const states = new Set(g.map((r) => stateOf.get(r.id) || 'hidden'));
        drawings.push({
          canvasId: sheetId,
          solid: d.solid,
          face: d.faceIndex,
          ...(d.view ? { view: d.view } : {}),
          strokeIds: d.strokeIds,
          x: d.x,
          y: d.y,
          z: d.z,
          bbox: d.bbox,
          state: states.has('hidden') ? 'hidden' : states.has('pending') ? 'pending' : 'denied',
        });
      }
    }
    drawings.sort((a, b) => b.strokeIds[0] - a.strokeIds[0]);
    const answers = reviews
      .filter((rv) => rv.seen_at == null && (rv.state === 'approved' || rv.state === 'denied'))
      .map((rv) => ({ id: rv.id, state: rv.state }));
    return { drawings, answers };
  }

  function request(canvasId, ids, painterKey, sessionId, nowMs) {
    const root = rootOf(canvasId);
    const wanted = cleanIds(ids);
    if (!painterKey) throw fail(403, 'Not your drawing');
    const own = new Map(stmts.listOwnFlaggedStrokes
      .all(root.id, root.id, painterKey, sessionId || '').map((r) => [r.id, r.canvas_id]));
    const reviews = stmts.listOwnReviews.all(painterKey, root.id);
    const settled = new Set(reviews
      .filter((rv) => rv.state === 'pending' || rv.state === 'denied')
      .flatMap((rv) => JSON.parse(rv.stroke_ids)));
    if (reviews.filter((rv) => rv.state === 'pending').length >= MAX_PENDING_PER_ARTIST) {
      throw fail(429, 'You already have many reviews waiting. Please try again later.');
    }
    const bySheet = new Map();
    for (const id of wanted) {
      if (!own.has(id)) throw fail(403, 'Not your drawing');
      if (settled.has(id)) continue; // asked before: one answer per drawing
      const sid = own.get(id);
      if (!bySheet.has(sid)) bySheet.set(sid, []);
      bySheet.get(sid).push(id);
    }
    dbCtx.tx(() => {
      for (const [sid, list] of bySheet) {
        stmts.insertFlagReview.run(root.id, sid, painterKey, JSON.stringify(list), nowMs);
      }
    });
    return { ok: true, requested: bySheet.size > 0 };
  }

  function markSeen(canvasId, painterKey, nowMs) {
    const root = rootOf(canvasId);
    if (painterKey) stmts.markOwnReviewsSeen.run(nowMs, painterKey, root.id);
    return { ok: true };
  }

  function strokesOf(review) {
    return JSON.parse(review.stroke_ids)
      .map((id) => stmts.getStrokeWithBbox.get(id))
      .filter((r) => r && r.removed_at == null);
  }

  // For moderators. A request whose drawing is gone or already visible closes itself.
  function listPending(canvasId, nowMs) {
    const root = rootOf(canvasId);
    const items = [];
    for (const rv of stmts.listPendingReviews.all(root.id)) {
      const rows = strokesOf(rv).filter((r) => r.flag != null && r.flag_override !== 'safe');
      if (rows.length === 0) {
        stmts.decideFlagReview.run('gone', nowMs, null, rv.id);
        continue;
      }
      const sheet = stmts.getCanvasById.get(rv.canvas_id);
      items.push({
        ...describeGroup(sheet, attachViews(dbCtx, rows, sheet.face), limits),
        reviewId: rv.id,
        askedAt: rv.created_at,
      });
    }
    return { reviews: items };
  }

  function decide(reviewId, decision, by, nowMs) {
    if (decision !== 'approve' && decision !== 'deny') throw fail(400, 'Expected approve or deny');
    const rv = stmts.getFlagReview.get(Number(reviewId));
    if (!rv) throw fail(404, 'Review not found');
    const state = decision === 'approve' ? 'approved' : 'denied';
    if (stmts.decideFlagReview.run(state, nowMs, by, rv.id).changes === 0) {
      throw fail(409, 'Someone already answered this one.');
    }
    const ids = strokesOf(rv).map((r) => r.id);
    const res = ids.length === 0
      ? { bySheet: [] }
      : decision === 'approve'
        ? safety.markStrokesSafe(rv.canvas_id, ids)
        : safety.markStrokesNsfw(rv.canvas_id, ids);
    return { state, canvasId: rv.canvas_id, painterKey: rv.painter_key, bySheet: res.bySheet };
  }

  // Everything the same hand drew here in one go, so a whole drawing can be marked with one tap. Anybody can ask
  // for its frame, so it must not show that an anonymous mark and a signed one are by the same person.
  function findDrawing(strokeId) {
    const seed = stmts.getStrokeWithBbox.get(Number(strokeId));
    if (!seed || seed.removed_at != null) throw fail(404, 'Mark not found');
    const span = 30 * 60 * 1000;
    const rows = stmts.listArtistStrokesAround
      .all(seed.canvas_id, seed.painter_key || seed.session_id, seed.created_at - span, seed.created_at + span)
      .filter((r) => r.q <= seed.q * 6 && r.q >= seed.q / 6 && r.author_name === seed.author_name);
    const inside = new Set([seed.id]);
    const done = () => ({ ids: [...inside].sort((x, y) => x - y), canvasId: seed.canvas_id, rootId: resolveRootId(dbCtx, seed.canvas_id) });
    if (isSpaceFace(stmts.getCanvasById.get(seed.canvas_id).face)) {
      const balls = rows.map((r) => ({ ...stmts.getSpaceStroke.get(r.id), width: r.width }));
      const open = balls.filter((b) => b.id === seed.id);
      while (open.length > 0) {
        const a = open.pop();
        for (const b of balls) {
          if (inside.has(b.id) || Math.hypot(a.cx - b.cx, a.cy - b.cy, a.cz - b.cz) > (a.radius + b.radius) * 1.15) continue;
          inside.add(b.id);
          open.push(b);
        }
      }
      return done();
    }
    const queue = [seed];
    while (queue.length > 0) {
      const a = queue.pop();
      const padA = Math.max(a.maxx - a.minx, a.maxy - a.miny) * 0.2 + a.width * 1.5;
      for (const b of rows) {
        if (inside.has(b.id)) continue;
        const pad = Math.max(padA, b.width * 1.5);
        if (a.maxx + pad < b.minx || a.minx - pad > b.maxx || a.maxy + pad < b.miny || a.miny - pad > b.maxy) continue;
        inside.add(b.id);
        queue.push(b);
      }
    }
    return done();
  }

  return { listMine, request, markSeen, listPending, decide, findDrawing };
}
