// The pages' side of spaces: /api/canvases/:id/spaces… and /api/spaces/:id…

import { cleanSpot } from '../public/shared/spaces.js';
import { createRateLimiter } from './budget.js';
import { getRootCanvasById } from './canvases.js';
import { readJsonBody, sendJson } from './http-utils.js';
import { spacesFor } from './spaces.js';

const NO_STORE = { 'Cache-Control': 'no-store' };
const TOUCH_MS = 4000; // the small picture outside follows the drawings inside this often

// 'closed' or 'status' of a canvas, also for the people inside its spaces
export function tellState(dbCtx, events, name, canvas) {
  events.emit(canvas.id, name, { canvas });
  for (const s of spacesFor(dbCtx).all(canvas.id)) events.emit(s.homeId, 'space', { changed: true });
}

// Tells the open pages what happened to a space: those who see it from outside and those who are in it
export function createSpaceNews(dbCtx, events) {
  const spaces = spacesFor(dbCtx);
  const touched = new Map(); // space id -> when somebody was told last
  return {
    changed(now, before = null) {
      const gone = now.removedAt !== null;
      if (before && before.outerId !== null && (gone || before.outerId !== now.outerId)) events.emit(before.outerId, 'spaces', { gone: now.id });
      if (!gone && now.outerId !== null) events.emit(now.outerId, 'spaces', { space: spaces.publicSpace(now) });
      events.emit(now.homeId, 'space', gone ? { gone: true } : { changed: true });
    },
    // Somebody drew in it or erased something
    touched(rootId, nowMs) {
      const space = spaces.byHome(rootId);
      if (!space || space.outerId === null || nowMs - (touched.get(space.id) || 0) < TOUCH_MS) return;
      if (touched.size > 500) touched.clear();
      touched.set(space.id, nowMs);
      setTimeout(() => {
        const now = spaces.byId(space.id);
        if (now && now.outerId !== null && now.removedAt === null) events.emit(now.outerId, 'spaces', { space: spaces.publicSpace(now), touched: true });
      }, TOUCH_MS).unref();
    },
  };
}

export function createSpaceHandler({ dbCtx, config, auth, news, nowFn }) {
  const { limits } = config;
  const spaces = spacesFor(dbCtx);
  const checkLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 6, RATE_BURST: 20 });
  const searchLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 0.7, RATE_BURST: 5 });
  const changeLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 1.5, RATE_BURST: 15 });
  let searching = 0;

  return async function handleSpaces(req, res, pathname, url) {
    const { method } = req;
    const answer = (status, data) => { sendJson(req, res, status, data, NO_STORE); return true; };
    const fail = (out) => answer(out.status, { error: out.error, reason: out.reason, ...(out.check ? { check: out.check } : {}) });
    const unlimited = auth.isMaster(req);
    const tooFast = () => {
      if (unlimited) return false;
      const rate = changeLimiter.consume(auth.getOrCreateVisitorSession(req, res), auth.getIpKey(req), nowFn());
      if (!rate.ok) answer(429, { error: 'Too many changes at once. Please wait a moment.', retryAfter: rate.retryAfter });
      return !rate.ok;
    };
    // A canvas, or the inside of a space that is still there
    const rootBy = (id) => {
      const root = getRootCanvasById(dbCtx, id);
      return root && (root.space_id == null || spaces.byHome(root.id)?.removedAt === null) ? root : null;
    };

    let m = pathname.match(/^\/api\/canvases\/(\d+)\/(spaces|my-spaces)(?:\/(check|free))?$/);
    if (m) {
      const root = rootBy(Number(m[1]));
      if (!root) return answer(404, { error: 'Canvas not found' });
      const ask = m[3];
      const isList = !ask && method === 'GET';
      const user = auth.getAccount(req, !isList || m[2] === 'my-spaces');
      if (user && m[2] === 'my-spaces') spaces.room.saw(user.id, nowFn());
      if (m[2] === 'my-spaces') {
        if (!isList) return false;
        if (!user) return answer(401, { error: 'Sign in to have a space of your own.' });
        const mainId = spaces.mainOf(root.id);
        const show = (s) => ({ ...spaces.publicSpace(s, user.id), ...(s.outerId === null ? {} : { way: spaces.trail(s) }) });
        if (!unlimited && dbCtx.stmts.getCanvasById.get(mainId).state === 'open') dbCtx.tx(() => spaces.unlocks.open(mainId, user.id, limits, nowFn()));
        const { mine, left } = spaces.room.of(mainId, user.id, limits, nowFn());
        return answer(200, { spaces: spaces.mine(mainId, user.id).map(show), invited: spaces.invited(mainId, user.id).map(show), unlocked: spaces.unlockedFor(mainId, user.id, limits, unlimited), used: mine, room: mine + left,
          ...(unlimited ? { unlimited } : { next: spaces.unlocks.next(mainId, user.id, limits) }) });
      }
      if (isList) return answer(200, { spaces: spaces.list(root.id).map((s) => spaces.publicSpace(s, user?.id ?? null)) });
      if (method !== (ask ? 'GET' : 'POST')) return false;
      if (method === 'POST' && !auth.checkSameOrigin(req)) return answer(403, { error: 'Origin mismatch' });
      if (!user) return answer(401, { error: 'Sign in to have a space of your own.' });

      if (ask) {
        const rate = unlimited ? { ok: true } : (ask === 'free' ? searchLimiter : checkLimiter).consume(auth.getOrCreateVisitorSession(req, res), auth.getIpKey(req), nowFn());
        if (!rate.ok) return answer(429, { error: 'Too fast', retryAfter: rate.retryAfter });
        const get = (k) => url.searchParams.get(k);
        const num = (k) => (get(k) === null ? NaN : Number(get(k)));
        const spot = cleanSpot({ solid: get('solid'), on: get('on'), face: num('face'), x: num('x'), y: num('y'), z: num('z') });
        if (!spot) return answer(400, { error: 'Invalid place' });
        const moving = get('move') === null ? null : num('move');
        const own = moving === null ? null : spaces.byId(moving);
        const no = (moving === null ? spaces.noNew(spaces.mainOf(root.id), spot.solid, { userId: user.id, ipKey: auth.getIpKey(req), unlimited }, limits, nowFn()) : null)
          ?? spaces.barred(root, user.id, own?.ownerId === user.id ? own : null);
        if (no) return answer(200, { ok: false, place: null, reason: no.reason, error: no.error, marks: [] });
        if (ask === 'check') {
          await spaces.prepare(root.id, spot);
          return answer(200, spaces.check(root.id, spot, moving));
        }
        if (searching >= 2) return answer(429, { error: 'Too fast', retryAfter: 1 });
        searching++;
        try {
          return answer(200, { place: await spaces.findFree(root.id, spot, moving) });
        } finally { searching--; }
      }

      if (tooFast()) return true;
      const spot = cleanSpot(await readJsonBody(req, limits.BODY_MAX_BYTES));
      if (!spot) return answer(400, { error: 'Invalid place' });
      await spaces.prepare(root.id, spot);
      const now = rootBy(root.id);
      if (!now) return answer(404, { error: 'Canvas not found' });
      const out = spaces.create(now, spot, { userId: user.id, ipKey: auth.getIpKey(req), unlimited }, limits, nowFn());
      if (!out.ok) return fail(out);
      news.changed(out.space);
      return answer(201, { space: spaces.publicSpace(out.space, user.id) });
    }

    m = pathname.match(/^\/api\/spaces\/(\d+)(?:\/(place|out|restore|members)(?:\/([\w-]{1,40}))?)?$/);
    if (!m) return false;
    const [, id, what = '', name] = m;
    const allowed = what === '' ? ['PATCH', 'DELETE'] : what === 'members' && name ? ['DELETE'] : name ? [] : ['POST'];
    if (!allowed.includes(method)) return false;
    if (!auth.checkSameOrigin(req)) return answer(403, { error: 'Origin mismatch' });
    const user = auth.getAccount(req);
    if (!user) return answer(401, { error: 'Sign in required' });
    if (tooFast()) return true;
    const body = method === 'DELETE' ? null : await readJsonBody(req, limits.BODY_MAX_BYTES);
    const spot = what === 'place' ? cleanSpot({ ...body, solid: spaces.byId(Number(id))?.solid }) : null;
    const target = what === 'place' ? rootBy(Number(body?.root)) : null;
    if (what === 'place' && (!spot || !target)) return answer(400, { error: 'Invalid place' });
    if (target) await spaces.prepare(target.id, spot);

    const space = spaces.byId(Number(id)); // as it is after all the waiting
    if (!space || (space.removedAt !== null && what !== 'restore')) return answer(404, { error: 'This space does not exist anymore.' });
    const isOwner = space.ownerId === user.id;
    const isHost = what === 'out' && space.outerId !== null && spaces.byHome(space.outerId)?.ownerId === user.id;
    if (!isOwner && !isHost) return answer(403, { error: 'This is not your space.' });
    if (dbCtx.stmts.getCanvasById.get(space.mainId).state !== 'open') return answer(409, { error: 'Canvas is closed', reason: 'closed' });
    let out;
    if (what === 'members') out = name ? spaces.removeMember(space, name) : spaces.addMember(space, body?.username);
    else if (what === 'place') out = spaces.move(space, rootBy(target.id) ?? target, spot, user.id);
    else if (what === 'out') out = { ok: true, space: spaces.sendOut(space) };
    else if (what === 'restore') out = spaces.restore(space, nowFn(), limits, unlimited);
    else if (method === 'PATCH') out = spaces.update(space, { isPublic: body?.isPublic, bg: body?.bg });
    else out = { ok: true, space: spaces.release(space, nowFn()) };
    if (!out.ok) return fail(out);
    news.changed(out.space, space);
    return answer(200, { space: isOwner && out.space.removedAt === null ? spaces.publicSpace(out.space, user.id) : null });
  };
}
