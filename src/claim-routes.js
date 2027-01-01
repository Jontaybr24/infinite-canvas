// The pages' side of claimed spaces: /api/canvases/:id/claims… and /api/claims/:id…

import { CLAIM_SIZES, cleanBackground, cleanPlace } from '../public/shared/claims.js';
import { createRateLimiter } from './budget.js';
import { getRootCanvasById } from './canvases.js';
import { claimsFor } from './claims.js';
import { readJsonBody, sendJson } from './http-utils.js';

const NO_STORE = { 'Cache-Control': 'no-store' };

export function createClaimHandler({ dbCtx, config, auth, events, nowFn }) {
  const { limits } = config;
  const claims = claimsFor(dbCtx);
  const checkLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 6, RATE_BURST: 20 });
  const searchLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 0.7, RATE_BURST: 5 });
  const changeLimiter = createRateLimiter({ ...limits, RATE_PER_SEC: 1.5, RATE_BURST: 15 });
  let searching = 0;

  return async function handleClaims(req, res, pathname, url) {
    const { method } = req;
    const answer = (status, data) => { sendJson(req, res, status, data, NO_STORE); return true; };
    const fail = (out) => answer(out.status, { error: out.error, reason: out.reason, ...(out.check ? { check: out.check } : {}) });
    // Everybody is told what changed. `people`: it may also have changed what the reader is allowed to do there
    const changed = (rootId, id, people) => {
      const now = claims.byId(id);
      events.emit(rootId, 'claims', now ? { claim: claims.publicClaim(now, null), people } : { gone: id });
    };
    const tooFast = () => {
      const rate = changeLimiter.consume(auth.getOrCreateVisitorSession(req, res), auth.getIpKey(req), nowFn());
      if (!rate.ok) answer(429, { error: 'Too many changes at once. Please wait a moment.', retryAfter: rate.retryAfter });
      return !rate.ok;
    };

    let m = pathname.match(/^\/api\/canvases\/(\d+)\/claims(?:\/(check|free))?$/);
    if (m) {
      const root = getRootCanvasById(dbCtx, Number(m[1]));
      if (!root) return answer(404, { error: 'Canvas not found' });
      const isList = !m[2] && method === 'GET';
      const user = auth.getAccount(req, dbCtx, !isList);
      if (isList) {
        return answer(200, { claims: claims.list(root.id).map((c) => claims.publicClaim(c, user?.id)) });
      }
      if (method !== (m[2] ? 'GET' : 'POST')) return false;
      if (method === 'POST' && !auth.checkSameOrigin(req)) return answer(403, { error: 'Origin mismatch' });
      if (!user) return answer(401, { error: 'Sign in to claim a space.' });
      if (root.state !== 'open') return answer(409, { error: 'Canvas is closed', reason: 'closed' });
      const who = {
        userId: user.id, ipKey: auth.getIpKey(req),
        sessionId: auth.getOrCreateVisitorSession(req, res), painterKey: auth.getOrCreatePainterKey(req, res),
      };

      if (m[2]) {
        const rate = (m[2] === 'free' ? searchLimiter : checkLimiter).consume(who.sessionId, who.ipKey, nowFn());
        if (!rate.ok) return answer(429, { error: 'Too fast', retryAfter: rate.retryAfter });
        const num = (k) => Math.round(Number(url.searchParams.get(k)));
        const place = cleanPlace({ solid: url.searchParams.get('solid'), x: num('x'), y: num('y'), r: num('r') });
        if (!place) return answer(400, { error: 'Invalid place' });
        if (m[2] === 'check') {
          await claims.prepare(root.id, place);
          return answer(200, claims.check(root.id, place, who));
        }
        if (searching >= 2) return answer(429, { error: 'Too fast', retryAfter: 1 });
        searching++;
        try {
          return answer(200, { place: await claims.findFree(root.id, place, who) });
        } finally { searching--; }
      }

      if (tooFast()) return true;
      const body = await readJsonBody(req, limits.BODY_MAX_BYTES);
      const place = cleanPlace(body);
      const bg = cleanBackground(body?.bg ?? null);
      if (!place || bg === undefined) return answer(400, { error: `Invalid place. Sizes are ${CLAIM_SIZES.join(', ')}.` });
      await claims.prepare(root.id, place);
      const now = getRootCanvasById(dbCtx, root.id);
      if (!now || now.state !== 'open') return answer(409, { error: 'Canvas is closed', reason: 'closed' });
      const out = claims.create(root, place, bg, who, nowFn());
      if (!out.ok) return fail(out);
      changed(root.id, out.claim.id, true);
      return answer(201, { claim: claims.publicClaim(out.claim, user.id) });
    }

    m = pathname.match(/^\/api\/claims\/(\d+)(?:\/guests(?:\/([\w-]{1,40}))?)?$/);
    if (!m) return false;
    const isGuests = pathname.includes('/guests');
    const allowed = isGuests ? (m[2] ? ['DELETE'] : ['POST']) : ['PATCH', 'DELETE'];
    if (!allowed.includes(method)) return false;
    if (!auth.checkSameOrigin(req)) return answer(403, { error: 'Origin mismatch' });
    const user = auth.getAccount(req, dbCtx);
    if (!user) return answer(401, { error: 'Sign in required' });
    if (tooFast()) return true;
    const body = method === 'DELETE' ? null : await readJsonBody(req, limits.BODY_MAX_BYTES);
    const claim = claims.byId(Number(m[1]));
    if (!claim) return answer(404, { error: 'This space does not exist anymore.' });
    if (claim.userId !== user.id) return answer(403, { error: 'This is not your space.' });
    if (dbCtx.stmts.getCanvasById.get(claim.rootId).state !== 'open') return answer(409, { error: 'Canvas is closed', reason: 'closed' });
    let out = { ok: true };
    if (isGuests) out = m[2] ? claims.removeGuest(claim, m[2]) : claims.addGuest(claim, body?.username);
    else if (method === 'PATCH') out = claims.setBackground(claim, body?.bg);
    else claims.release(claim);
    if (!out.ok) return fail(out);
    changed(claim.rootId, claim.id, isGuests);
    const now = claims.byId(claim.id);
    return answer(200, { claim: now ? claims.publicClaim(now, user.id) : null });
  };
}
