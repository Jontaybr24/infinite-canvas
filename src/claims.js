// Claimed spaces: a part of a shape where only one account and its guests may draw, and may erase everything.
// What belongs to a claim is worked out in public/shared/claims.js; here are the rules, the storage and the
// search for places that are still free.

import {
  boxOf, boxesMeet, claimBox, claimPoly, claimsAround, claimsOverlap, cleanBackground, everyFace, lineTouches, padIn3D, padOf, reachesCenter,
} from '../public/shared/claims.js';
import { decodePoints } from '../public/shared/codec.js';
import { parseFaceKey, parseSpaceKey, sheetKey, spaceKey } from '../public/shared/solids.js';
import { getShape } from '../public/shared/space-layout.js';
import { marksInBody, spacePoints } from './space-strokes.js';

export const MAX_GUESTS = 50;
export const MAX_PER_NETWORK = 3; // on one canvas, so nobody takes everything with many accounts
export const MAX_PER_CANVAS = 2000;
const MAX_SHOWN = 30; // so many drawings in the way are pointed out on each face
const SEARCH_MS = 2500; // work on one search; waiting for others does not count,
const SEARCH_WAIT_MS = 10000; // but in the end somebody waits for the answer
const SLICE_MS = 6; // longest piece of a search before others get their turn
const FAR = 2 ** 28;

const pause = () => new Promise((resolve) => { setImmediate(resolve); });
const refuse = (status, error, reason) => ({ ok: false, status, error, ...(reason ? { reason } : {}) });

const known = new WeakMap();
export function claimsFor(dbCtx) {
  if (!known.has(dbCtx)) known.set(dbCtx, createClaims(dbCtx));
  return known.get(dbCtx);
}

function createClaims(dbCtx) {
  const { db, stmts } = dbCtx;
  const sql = {
    list: db.prepare(`SELECT c.*, u.username, u.display_name FROM claims c LEFT JOIN users u ON u.id = c.user_id WHERE c.root_id = ? ORDER BY c.id`),
    guests: db.prepare(`SELECT g.claim_id, g.user_id, u.username, u.display_name FROM claim_guests g JOIN claims c ON c.id = g.claim_id
      JOIN users u ON u.id = g.user_id WHERE c.root_id = ? ORDER BY LOWER(u.username)`),
    rootOf: db.prepare('SELECT root_id FROM claims WHERE id = ?'),
    insert: db.prepare('INSERT INTO claims (root_id, solid, x, y, r, user_id, ip_key, bg, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    setBg: db.prepare('UPDATE claims SET bg = ? WHERE id = ?'),
    addGuest: db.prepare('INSERT OR IGNORE INTO claim_guests (claim_id, user_id) VALUES (?, ?)'),
    removeGuest: db.prepare('DELETE FROM claim_guests WHERE claim_id = ? AND user_id = ?'),
    removeGuests: db.prepare('DELETE FROM claim_guests WHERE claim_id = ?'),
    remove: db.prepare('DELETE FROM claims WHERE id = ?'),
    person: db.prepare('SELECT id FROM people WHERE name = ?'),
  };

  function* marksIn(box, ids) { for (const id of JSON.parse(ids)) yield* dbCtx.marks.near(id, box); }
  function* unread(box, ids) { for (const id of JSON.parse(ids)) yield* dbCtx.marks.warm(id, box); }

  const cache = new Map(); // root id -> claims
  function list(rootId) {
    let all = cache.get(rootId);
    if (!all) {
      const guests = Map.groupBy(sql.guests.all(rootId), (g) => g.claim_id);
      all = sql.list.all(rootId).map((c) => ({
        id: c.id, rootId, solid: c.solid, x: c.x, y: c.y, r: c.r, bg: c.bg ? JSON.parse(c.bg) : null,
        userId: c.user_id, ipKey: c.ip_key, owner: c.user_id === null ? null : c.display_name || c.username, createdAt: c.created_at,
        guests: (guests.get(c.id) || []).map((g) => ({ id: g.user_id, username: g.username, displayName: g.display_name || g.username })),
      }));
      cache.set(rootId, all);
    }
    return all;
  }
  const forget = (rootId = null) => { if (rootId === null) cache.clear(); else cache.delete(rootId); };
  const byId = (id) => {
    const row = sql.rootOf.get(id);
    return row ? list(row.root_id).find((c) => c.id === id) : null;
  };
  const isMember = (claim, userId) => userId != null && (claim.userId === userId || claim.guests.some((g) => g.id === userId));

  // The claims a stroke touches. `face` is the key of its sheet, `line` = { points, pad, box } or { xyz, pad, seen }.
  function touchedBy(rootId, face, { points, xyz, pad, box, seen = null }) {
    const all = list(rootId);
    if (all.length === 0) return all;
    const space = face ? parseSpaceKey(face) : null;
    if (space) return claimsAround(all.filter((c) => c.solid === space.solid), xyz, pad, seen);
    const at = face ? parseFaceKey(face) : { solid: 'flat', face: 0 };
    return all.filter((c) => c.solid === at.solid && boxesMeet(boxOf(c), box) && lineTouches(points, pad, claimPoly(c, at.face)));
  }

  const lineOf = (row) => ({ points: decodePoints(row.pts, row.ox, row.oy, row.q), pad: padOf(row), box: row });

  // The sheets of one shape by id, with the number of their face
  function sheetsOf(rootId, solid) {
    const sheets = new Map();
    if (solid === 'flat') sheets.set(rootId, 0);
    else {
      for (const f of getShape(solid).faces) {
        const sheet = stmts.getChildSheet.get(rootId, sheetKey(solid, f.index));
        if (sheet) sheets.set(sheet.id, f.index);
      }
    }
    return { sheets, ids: JSON.stringify([...sheets.keys()]), space: stmts.getChildSheet.get(rootId, spaceKey(solid))?.id ?? null };
  }

  // Tells whose marks are no obstacle: those of the person who asks
  function ownMarks({ userId, painterKey, sessionId }) {
    const [painter, session] = [painterKey, sessionId].map((name) => (name ? sql.person.get(name)?.id : undefined));
    const same = (a, b) => a !== undefined && b !== null && Number(b) === Number(a);
    return (row) => (userId != null && row.user_id === userId) || same(painter, row.painter_key) || same(session, row.session_id);
  }

  // To be awaited before `check` and `create`: reads the old marks there without holding up everybody else
  async function prepare(rootId, place) {
    let since = performance.now();
    for (const _ of unread(claimBox(place), sheetsOf(rootId, place.solid).ids)) {
      if (performance.now() - since > SLICE_MS) { await pause(); since = performance.now(); }
    }
  }

  // Can `who` have this place? Says which drawings are in the way, on which faces.
  function check(rootId, place, who) {
    if (reachesCenter(place)) return { ok: false, reason: 'center', marks: [], faces: [], space: false };
    const other = list(rootId).find((c) => claimsOverlap(c, place));
    if (other) return { ok: false, reason: 'claimed', owner: other.owner, marks: [], faces: [], space: false };
    const { sheets, ids, space } = sheetsOf(rootId, place.solid);
    const isOwn = ownMarks(who);
    const box = claimBox(place);
    const polys = new Map();
    const count = new Map();
    const marks = [];
    let unsigned = false; // marks without a name that only this person knows to be theirs
    for (const row of marksIn(box, ids)) {
      const face = sheets.get(row.canvas_id);
      if ((count.get(face) || 0) >= MAX_SHOWN) {
        if (count.size === sheets.size && [...count.values()].every((n) => n >= MAX_SHOWN)) break;
        continue;
      }
      const own = isOwn(row);
      if (own && (unsigned || row.author_name !== null)) continue;
      if (!polys.has(face)) polys.set(face, claimPoly(place, face));
      const { points, pad } = lineOf(row);
      if (!lineTouches(points, pad, polys.get(face))) continue;
      if (own) { unsigned = true; continue; }
      count.set(face, (count.get(face) || 0) + 1);
      marks.push({ face, box: [row.minx, row.miny, row.maxx, row.maxy] });
    }
    let inAir = 0;
    if (space !== null) {
      for (const row of marksInBody(dbCtx, space, place, (m) => !(isOwn(m) && (unsigned || m.author_name !== null)))) {
        if (isOwn(row)) { unsigned = true; continue; }
        marks.push({ at: [row.cx, row.cy, row.cz], r: row.radius, a: [row.ax, row.ay] });
        if (++inAir >= MAX_SHOWN) break;
      }
    }
    const free = marks.length === 0;
    return { ok: free, ...(free ? { unsigned } : { reason: 'drawings' }), marks, faces: [...count.keys()].sort((a, b) => a - b), space: inAir > 0 };
  }

  // The free place nearest to X, Y. Looks further away in growing rings, close together near the start.
  async function findFree(rootId, start, who) {
    const { solid, r } = start;
    const began = performance.now();
    let since = began;
    let worked = 0;
    const { ids, space } = sheetsOf(rootId, solid);
    const isOwn = ownMarks(who);
    const lines = new Map(); // decoded lines that are larger than the place
    const points = new Map(); // and 3D marks
    const blocks = []; // boxes of the last lines that were in the way: mostly they are in the way of the next place too
    const long = []; // and the larger ones of them
    const remember = (all, one) => { if (all.push(one) > 200) all.shift(); return false; };
    const crosses = (line, b) => lineTouches(line.points, line.pad, [[b.minx, b.miny], [b.maxx, b.miny], [b.maxx, b.maxy], [b.minx, b.maxy]]);
    const isBlocked = (place) => {
      const box = claimBox(place);
      return list(rootId).some((c) => claimsOverlap(c, place)) || blocks.some((b) => boxesMeet(b, box))
        || long.some((line) => boxesMeet(line.box, box) && crosses(line, box));
    };
    const isFree = (place) => {
      const box = claimBox(place);
      for (const row of marksIn(box, ids)) {
        if (isOwn(row)) continue;
        if (Math.max(row.maxx - row.minx, row.maxy - row.miny) <= r) {
          return remember(blocks, { minx: row.minx, maxx: row.maxx, miny: row.miny, maxy: row.maxy });
        }
        if (!lines.has(row.id)) lines.set(row.id, lineOf(row));
        const line = lines.get(row.id);
        if (crosses(line, box)) return remember(long, line);
      }
      if (space === null) return true;
      return marksInBody(dbCtx, space, place, (row) => !isOwn(row), points).next().done;
    };
    const grid = Math.max(1, r / 4);
    const snap = (v) => Math.round(v / grid) * grid;
    for (let dist = 0; dist < FAR; dist += Math.max(r / 2, dist / 24)) {
      const around = Math.max(1, Math.ceil((2 * Math.PI * dist) / Math.max(r / 2, dist / 12)));
      for (let i = 0; i < around; i++) {
        const a = (i / around) * 2 * Math.PI;
        const place = { solid, r, x: snap(start.x + Math.cos(a) * dist), y: snap(start.y + Math.sin(a) * dist) };
        if (Math.max(Math.abs(place.x), Math.abs(place.y)) > FAR) continue;
        if (!reachesCenter(place) && !isBlocked(place)) {
          if (!unread(claimBox(place), ids).next().done) {
            worked += performance.now() - since;
            await prepare(rootId, place);
            since = performance.now();
          }
          if (isFree(place)) return place;
        }
        if (performance.now() - since > SLICE_MS) {
          worked += performance.now() - since;
          if (worked > SEARCH_MS || performance.now() - began > SEARCH_WAIT_MS) return null;
          await pause();
          since = performance.now();
        }
      }
    }
    return null;
  }

  function create(root, place, bg, { userId, ipKey, painterKey, sessionId }, nowMs) {
    const out = dbCtx.tx(() => {
      const all = list(root.id);
      if (all.some((c) => c.userId === userId)) return refuse(409, 'You already have a space on this canvas.', 'one');
      if (all.filter((c) => c.ipKey === ipKey).length >= MAX_PER_NETWORK) return refuse(409, 'Too many spaces were claimed from your network.', 'network');
      if (all.length >= MAX_PER_CANVAS) return refuse(409, 'There are no more spaces on this canvas.', 'full');
      const seen = check(root.id, place, { userId, painterKey, sessionId });
      if (!seen.ok) return { ...refuse(409, 'This place is not free.', 'taken'), check: seen };
      const id = Number(sql.insert.run(root.id, place.solid, place.x, place.y, place.r, userId, ipKey, bg ? JSON.stringify(bg) : null, nowMs).lastInsertRowid);
      // 3D marks that are here already show on the faces of this space from now on
      const { space } = sheetsOf(root.id, place.solid);
      if (space !== null) for (const row of [...marksInBody(dbCtx, space, place)]) stmts.setAnchor.run(place.x, place.y, row.id);
      return { ok: true, id };
    });
    if (!out.ok) return out;
    forget(root.id);
    return { ok: true, claim: byId(out.id) };
  }

  function release(claim) {
    dbCtx.tx(() => { sql.removeGuests.run(claim.id); sql.remove.run(claim.id); });
    forget(claim.rootId);
  }

  function setBackground(claim, raw) {
    const bg = cleanBackground(raw);
    if (bg === undefined) return refuse(400, 'Invalid background');
    sql.setBg.run(bg ? JSON.stringify(bg) : null, claim.id);
    forget(claim.rootId);
    return { ok: true };
  }

  function addGuest(claim, name) {
    const user = typeof name === 'string' ? stmts.getUserByUsername.get(name.trim().replace(/^@/, '')) : null;
    if (!user) return refuse(404, 'There is no account with this username.');
    if (user.id === claim.userId) return refuse(400, 'This is your own space.');
    if (claim.guests.length >= MAX_GUESTS) return refuse(409, `You can invite ${MAX_GUESTS} people at most.`);
    sql.addGuest.run(claim.id, user.id);
    forget(claim.rootId);
    return { ok: true };
  }

  function removeGuest(claim, name) {
    const guest = claim.guests.find((g) => g.username.toLowerCase() === String(name).toLowerCase());
    if (!guest) return refuse(404, 'This person is not on your list.');
    sql.removeGuest.run(claim.id, guest.id);
    forget(claim.rootId);
    return { ok: true };
  }

  // What everybody may know about a claim; the guests are only for the owner
  function publicClaim(c, userId) {
    const role = userId == null ? null : c.userId === userId ? 'owner' : isMember(c, userId) ? 'guest' : null;
    return {
      id: c.id, solid: c.solid, x: c.x, y: c.y, r: c.r, bg: c.bg, owner: c.owner,
      ...(role ? { role } : {}),
      ...(role === 'owner' ? { guests: c.guests.map(({ username, displayName }) => ({ username, displayName })) } : {}),
    };
  }

  return {
    list, byId, isMember, prepare, check, findFree, create, release, setBackground, addGuest, removeGuest, publicClaim, forget,
    touchedBy,
    // The claims a saved stroke touches
    touchedByRow(rootId, face, row) {
      if (list(rootId).length === 0) return [];
      const space = face && parseSpaceKey(face);
      if (!space) return touchedBy(rootId, face, lineOf(row));
      const { view, ax, ay } = stmts.getSpaceStroke.get(row.id);
      return touchedBy(rootId, face, { xyz: spacePoints({ ...row, view }), pad: padIn3D(row), seen: { anchor: [ax, ay], faces: everyFace(space.solid) } });
    },
    // Puts the claims of an imported canvas back, without their owners
    addImported(rootId, place, bg, nowMs) {
      sql.insert.run(rootId, place.solid, place.x, place.y, place.r, null, '', bg ? JSON.stringify(bg) : null, nowMs);
      forget(rootId);
    },
    clear(rootId) {
      db.prepare('DELETE FROM claim_guests WHERE claim_id IN (SELECT id FROM claims WHERE root_id = ?)').run(rootId);
      db.prepare('DELETE FROM claims WHERE root_id = ?').run(rootId);
      forget(rootId);
    },
  };
}
