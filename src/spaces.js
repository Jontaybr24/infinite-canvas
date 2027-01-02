// Spaces: small shapes with canvases of their own, on a face of the big canvas or inside each other. Who may do
// what there, where one fits, and who pays for the marks. What is in the way is worked out in public/shared/spaces.js.

import { cleanBackground } from '../public/shared/backgrounds.js';
import { padOf } from '../public/shared/brushes/meta.js';
import { decodePoints } from '../public/shared/codec.js';
import { sheetKey, spaceKey } from '../public/shared/solids.js';
import { SHAPES } from '../public/shared/space-layout.js';
import { MAX_DEPTH, MOST_FOOT, boxAround, footOf, isBehind, reachesMiddle, spacesOverlap, touchesSpace } from '../public/shared/spaces.js';
import { getSheetsForRoot } from './canvases.js';
import { clearCanvas } from './clear-canvas.js';
import { castPoints, queryFaceCast } from './face-cast.js';
import { createRoom } from './space-room.js';
import { createUnlocks } from './space-unlocks.js';

export const MAX_MEMBERS = 50;
export const MAX_PER_NETWORK = 10; // people with a space from one network on one canvas
export const MAX_PER_CANVAS = 2000; // spaces that lie directly on one canvas
const MAX_SHOWN = 30; // so many drawings in the way are pointed out
const SEARCH_MS = 2500; // work on one search; waiting for others does not count,
const SEARCH_WAIT_MS = 10000; // but in the end somebody waits for the answer
const SLICE_MS = 6; // longest piece of work before others get their turn
const FAR = 2 ** 28;

const pause = () => new Promise((resolve) => { setImmediate(resolve); });
const refuse = (status, error, reason) => ({ ok: false, status, error, ...(reason ? { reason } : {}) });
const cap = (s) => s[0].toUpperCase() + s.slice(1);

const known = new WeakMap();
export function spacesFor(dbCtx) {
  if (!known.has(dbCtx)) known.set(dbCtx, createSpaces(dbCtx));
  return known.get(dbCtx);
}

function createSpaces(dbCtx) {
  const { db, stmts } = dbCtx;
  const unlocks = createUnlocks(dbCtx);
  const room = createRoom(dbCtx);
  const ALL = `SELECT s.*, COALESCE(NULLIF(u.display_name, ''), u.username) AS owner FROM spaces s LEFT JOIN users u ON u.id = s.owner_id`;
  const sql = {
    byId: db.prepare(`${ALL} WHERE s.id = ?`),
    byHome: db.prepare(`${ALL} WHERE s.home_id = ?`),
    inside: db.prepare(`${ALL} WHERE s.outer_id = ? AND s.removed_at IS NULL ORDER BY s.id`),
    near: db.prepare(`SELECT * FROM spaces WHERE outer_id = ? AND lies_on = ? AND face = ? AND removed_at IS NULL
      AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?`),
    ofPerson: db.prepare(`${ALL} WHERE s.main_id = ? AND s.owner_id = ? AND s.removed_at IS NULL ORDER BY s.id`),
    all: db.prepare(`${ALL} WHERE s.main_id = ? AND s.removed_at IS NULL ORDER BY s.id`),
    ofMember: db.prepare(`${ALL} JOIN space_members m ON m.space_id = s.id WHERE s.main_id = ? AND m.user_id = ? AND s.removed_at IS NULL ORDER BY s.id`),
    gone: db.prepare(`${ALL} WHERE s.main_id = ? AND s.owner_id = ? AND s.solid = ? AND s.removed_at IS NOT NULL ORDER BY s.removed_at DESC LIMIT 1`),
    toPurge: db.prepare('SELECT * FROM spaces WHERE removed_at IS NOT NULL AND removed_at < ? ORDER BY id LIMIT 1'),
    members: db.prepare(`SELECT u.id, u.username, u.display_name FROM space_members m JOIN users u ON u.id = m.user_id WHERE m.space_id = ? ORDER BY LOWER(u.username)`),
    isMember: db.prepare('SELECT 1 FROM space_members WHERE space_id = ? AND user_id = ?'),
    addMember: db.prepare('INSERT OR IGNORE INTO space_members (space_id, user_id) VALUES (?, ?)'),
    removeMember: db.prepare('DELETE FROM space_members WHERE space_id = ? AND user_id = ?'),
    people: db.prepare('SELECT COUNT(DISTINCT owner_id) AS n FROM spaces WHERE main_id = ? AND ip_key = ? AND owner_id != ? AND removed_at IS NULL'),
    count: db.prepare('SELECT COUNT(*) AS n FROM spaces WHERE outer_id = ? AND removed_at IS NULL'),
    insert: db.prepare(`INSERT INTO spaces (main_id, home_id, owner_id, ip_key, solid, outer_id, lies_on, face, x, y, z, is_public, bg, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    insertHome: db.prepare(`INSERT INTO canvases (title, state, started_at, closes_at, closed_at, close_reason, max_bytes, space_id) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`),
    setHome: db.prepare('UPDATE canvases SET space_id = ? WHERE id = ?'),
    place: db.prepare('UPDATE spaces SET outer_id = ?, lies_on = ?, face = ?, x = ?, y = ?, z = ? WHERE id = ?'),
    empty: db.prepare('UPDATE spaces SET outer_id = NULL WHERE outer_id = ?'),
    setRemoved: db.prepare('UPDATE spaces SET removed_at = ?, removed_by_mod = ? WHERE id = ?'),
    set: db.prepare('UPDATE spaces SET is_public = ?, bg = ? WHERE id = ?'),
    // The big canvas pays for strangers in public spaces
    used: db.prepare(`SELECT COALESCE(SUM(MAX(0, c.total_bytes - s.guest_bytes)), 0) AS own, COALESCE(SUM(s.guest_bytes), 0) AS guests
      FROM spaces s JOIN canvases c ON c.id = s.home_id WHERE s.main_id = ?`),
    addGuestMark: db.prepare('INSERT OR IGNORE INTO strokes_guest (id) VALUES (?)'),
    isGuestMark: db.prepare('SELECT 1 FROM strokes_guest WHERE id = ?'),
    addGuestBytes: db.prepare('UPDATE spaces SET guest_bytes = MAX(0, guest_bytes + ?) WHERE id = ?'),
  };

  const shape = (r) => r && {
    id: r.id, mainId: r.main_id, homeId: r.home_id, ownerId: r.owner_id, owner: r.owner ?? null, solid: r.solid, outerId: r.outer_id, on: r.lies_on, face: r.face,
    x: r.x, y: r.y, z: r.z, isPublic: r.is_public === 1, bg: r.bg ? JSON.parse(r.bg) : null, guestBytes: r.guest_bytes, createdAt: r.created_at, removedAt: r.removed_at, byMod: r.removed_by_mod === 1,
  };
  const byId = (id) => shape(sql.byId.get(id)) ?? null;
  const byHome = (homeId) => shape(sql.byHome.get(homeId)) ?? null;
  const list = (rootId) => sql.inside.all(rootId).map(shape);
  const mainOf = (rootId) => byHome(rootId)?.mainId ?? rootId;
  const nameOf = (s) => (s.owner ? `${s.owner}'s ${cap(s.solid)}` : `${cap(s.solid)} Space`);

  // May this person draw in the space, and who pays for it? Without a space: on the big canvas.
  function access(space, userId = null) {
    if (!space) return { role: null, draw: true, eraseAll: false, place: userId !== null, pays: 'shared' };
    if (space.removedAt !== null) return { role: space.ownerId === userId && userId !== null ? 'owner' : null, draw: false, eraseAll: false, place: false, pays: 'shared' };
    const role = userId === null ? null : space.ownerId === userId ? 'owner' : sql.isMember.get(space.id, userId) ? 'member' : null;
    if (role) return { role, draw: true, eraseAll: true, place: true, pays: 'space' };
    return { role, draw: space.isPublic, eraseAll: false, place: space.isPublic && userId !== null, pays: 'shared' };
  }

  // The spaces around one, from the big canvas to the space itself. Shorter when one of them lies nowhere.
  function chain(space) {
    const out = [space];
    for (let s = space; s.outerId !== null && s.outerId !== s.mainId;) {
      s = byHome(s.outerId);
      if (!s || out.length > 20) break;
      out.unshift(s);
    }
    return out;
  }
  const depthOf = (rootId) => { const s = byHome(rootId); return s ? chain(s).length : 0; };
  const heightOf = (space) => 1 + list(space.homeId).reduce((most, s) => Math.max(most, heightOf(s)), 0);

  // ---- where one fits ----

  // The sheet it would lie on and the one with the 3D marks of that shape; null while nobody has drawn there
  function sheetsAt(rootId, { on, face }) {
    return {
      sheet: on === 'flat' ? stmts.getCanvasById.get(rootId) : stmts.getChildSheet.get(rootId, sheetKey(on, face)) ?? null,
      air: stmts.getChildSheet.get(rootId, spaceKey(on)) ?? null,
    };
  }

  // Marks in the way, one by one. `inAir`: those of the 3D brush, where this face shows them
  function* marksAt({ sheet, air }, spot, inAir = null) {
    if (sheet) {
      for (const row of dbCtx.marks.near(sheet.id, boxAround(spot))) {
        if (!isBehind(row.q, spot.z) && touchesSpace(decodePoints(row.pts, row.ox, row.oy, row.q), padOf(row), spot)) yield [row.minx, row.miny, row.maxx, row.maxy];
      }
    }
    if (!air) return;
    for (const m of inAir ?? castAt(air, spot, footOf(spot))) {
      if (!isBehind(m.q, spot.z) && touchesSpace(m.points, m.pad, spot)) {
        const xs = m.points.map((p) => p.x), ys = m.points.map((p) => p.y);
        yield [Math.min(...xs) - m.pad, Math.min(...ys) - m.pad, Math.max(...xs) + m.pad, Math.max(...ys) + m.pad];
      }
    }
  }
  const castAt = (air, { on, face, x, y }, r) => queryFaceCast(dbCtx, air, on, face, { x, y, r }).rows
    .map((row) => ({ q: row.q, pad: padOf(row), points: castPoints(row, on, face) }));

  const spacesNear = (rootId, spot, r) => sql.near.all(rootId, spot.on, spot.face, spot.x - r, spot.x + r, spot.y - r, spot.y + r);
  const neighbor = (rootId, spot, but) => spacesNear(rootId, spot, footOf(spot) + MOST_FOOT).find((s) => s.id !== but && spacesOverlap(s, spot));

  // To be awaited before `check`, `create` and `move`: reads the old marks there without holding up everybody else
  async function prepare(rootId, spot) {
    const { sheet } = sheetsAt(rootId, spot);
    let since = performance.now();
    for (const _ of sheet ? dbCtx.marks.warm(sheet.id, boxAround(spot)) : []) {
      if (performance.now() - since > SLICE_MS) { await pause(); since = performance.now(); }
    }
  }

  // Is there room? `but` is the space that is being moved. Says what is in the way.
  function check(rootId, spot, but = null) {
    if (!byHome(rootId) && reachesMiddle(spot)) return { ok: false, reason: 'center', marks: [] };
    const other = neighbor(rootId, spot, but);
    if (other) return { ok: false, reason: 'space', owner: byId(other.id).owner, marks: [] };
    const marks = [];
    for (const box of marksAt(sheetsAt(rootId, spot), spot)) if (marks.push(box) >= MAX_SHOWN) break;
    return marks.length === 0 ? { ok: true, marks } : { ok: false, reason: 'drawings', marks };
  }

  // The free place nearest to X, Y. Looks further away in growing rings, close together near the start.
  async function findFree(rootId, start, but = null) {
    const began = performance.now();
    let since = began;
    let worked = 0;
    const sheets = sheetsAt(rootId, start);
    const r = footOf(start);
    const all = sheets.air ? castAt(sheets.air, start, FAR) : null;
    const blocks = []; // boxes of the last marks in the way: mostly they are in the way of the next place too
    const small = (b) => Math.max(b[2] - b[0], b[3] - b[1]) <= r * 2;
    const hits = (b, p) => b[0] < p.x + r * 0.6 && b[2] > p.x - r * 0.6 && b[1] < p.y + r * 0.6 && b[3] > p.y - r * 0.6;
    const inMain = !byHome(rootId);
    const grid = r / 8;
    const snap = (v) => Math.round(v / grid) * grid;
    for (let dist = 0; dist < FAR; dist += Math.max(r / 2, dist / 24)) {
      const around = Math.max(1, Math.ceil((2 * Math.PI * dist) / Math.max(r / 2, dist / 12)));
      for (let i = 0; i < around; i++) {
        const a = (i / around) * 2 * Math.PI;
        const spot = { ...start, x: dist === 0 ? start.x : snap(start.x + Math.cos(a) * dist), y: dist === 0 ? start.y : snap(start.y + Math.sin(a) * dist) };
        if (Math.max(Math.abs(spot.x), Math.abs(spot.y)) > FAR) continue;
        if (!(inMain && reachesMiddle(spot)) && !blocks.some((b) => small(b) && hits(b, spot)) && !neighbor(rootId, spot, but)) {
          if (sheets.sheet && !dbCtx.marks.warm(sheets.sheet.id, boxAround(spot)).next().done) {
            worked += performance.now() - since;
            await prepare(rootId, spot);
            since = performance.now();
          }
          const { value: box } = marksAt(sheets, spot, all).next();
          if (!box) return spot;
          if (blocks.push(box) > 200) blocks.shift();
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

  // ---- changes ----

  // Shapes somebody may have here
  const unlockedFor = (mainId, userId, limits, unlimited = false) => (unlimited ? [...SHAPES] : unlocks.unlocked(mainId, userId, limits));

  // Why this person can place nothing in here, wherever they try, or null. `space` is the one that is being moved.
  function barred(outerRoot, userId, space = null) {
    const outer = byHome(outerRoot.id);
    if (outerRoot.state !== 'open') return refuse(409, 'This canvas is closed.', 'closed');
    if (!access(outer, userId).place) return refuse(403, 'You cannot place a space in here.', 'private');
    if (space && outer && chain(outer).some((s) => s.id === space.id)) return refuse(409, 'A space cannot lie inside itself.', 'self');
    if (space && mainOf(outerRoot.id) !== space.mainId) return refuse(409, 'This space belongs to another canvas.', 'other');
    if (depthOf(outerRoot.id) + (space ? heightOf(space) : 1) > MAX_DEPTH) return refuse(409, `Spaces can lie inside each other up to ${MAX_DEPTH} deep.`, 'deep');
    if (space?.outerId !== outerRoot.id && sql.count.get(outerRoot.id).n >= MAX_PER_CANVAS) return refuse(409, 'There is no more room for spaces here.', 'full');
    return null;
  }

  function mayPlace(outerRoot, spot, userId, space = null) {
    const no = barred(outerRoot, userId, space);
    if (no) return no;
    const seen = check(outerRoot.id, spot, space?.id);
    return seen.ok ? seen : { ...refuse(409, 'This place is not free.', 'taken'), check: seen };
  }

  // Why this person can have no new space of this shape on this canvas, or null
  function noNew(mainId, solid, { userId, ipKey, unlimited = false }, limits, nowMs) {
    if (!unlockedFor(mainId, userId, limits, unlimited).includes(solid)) return refuse(403, 'You have not unlocked this shape yet.', 'locked');
    if (!unlimited && sql.ofPerson.all(mainId, userId).some((s) => s.solid === solid)) return refuse(409, 'You already have this space on this canvas.', 'one');
    if (!unlimited && sql.people.get(mainId, ipKey, userId).n >= MAX_PER_NETWORK) return refuse(409, 'Too many people from your network have a space here.', 'network');
    if (!room.hasRoomFor(mainId, userId, limits, nowMs, unlimited)) return refuse(409, 'There is no room for new spaces on this canvas right now.', 'room');
    return null;
  }

  // `unlimited`: the site's owner has as many spaces as they like. Only the room of the canvas ends that.
  function create(outerRoot, spot, who, limits, nowMs) {
    const { userId, ipKey, unlimited = false } = who;
    const mainId = mainOf(outerRoot.id);
    return dbCtx.tx(() => {
      const no = noNew(mainId, spot.solid, who, limits, nowMs);
      if (no) return no;
      const may = mayPlace(outerRoot, spot, userId);
      if (!may.ok) return may;
      const main = stmts.getCanvasById.get(mainId);
      const home = Number(sql.insertHome.run(`${cap(spot.solid)} Space`, main.state, nowMs, main.closes_at, null, null, limits.SPACE_MAX_BYTES).lastInsertRowid);
      const old = unlimited ? null : sql.gone.get(mainId, userId, spot.solid); // the one given back before cannot return any more
      if (old) sql.setRemoved.run(0, 0, old.id);
      const id = Number(sql.insert.run(mainId, home, userId, ipKey, spot.solid, outerRoot.id, spot.on, spot.face, spot.x, spot.y, spot.z, 0, null, nowMs).lastInsertRowid);
      sql.setHome.run(id, home);
      return { ok: true, space: byId(id) };
    });
  }

  function move(space, outerRoot, spot, userId) {
    return dbCtx.tx(() => {
      const may = mayPlace(outerRoot, { ...spot, solid: space.solid }, userId, space);
      if (!may.ok) return may;
      sql.place.run(outerRoot.id, spot.on, spot.face, spot.x, spot.y, spot.z, space.id);
      return { ok: true, space: byId(space.id) };
    });
  }

  // Back to its owner's list, with everything in it
  function sendOut(space) {
    sql.place.run(null, 'flat', 0, 0, 0, 0, space.id);
    return byId(space.id);
  }

  // Its owner can bring it back for a while, unless a moderator took it away
  const release = (space, nowMs, byMod = false) => { sql.setRemoved.run(nowMs, byMod ? 1 : 0, space.id); return byId(space.id); };

  // Undoes a release. When something else lies there by now, the space goes to its owner's list.
  function restore(space, nowMs, limits, unlimited = false) {
    if (space.removedAt === null) return { ok: true, space };
    if (space.byMod) return refuse(403, 'This space was removed by a moderator.', 'moderated');
    return dbCtx.tx(() => {
      if (nowMs - space.removedAt > limits.UNDO_WINDOW_MS) return refuse(409, 'It is too late to bring this space back.', 'late');
      if (!unlimited && sql.ofPerson.all(space.mainId, space.ownerId).some((s) => s.solid === space.solid)) return refuse(409, 'You already have a new one.', 'one');
      sql.setRemoved.run(null, 0, space.id);
      if (space.outerId !== null && (byHome(space.outerId)?.removedAt ?? null) === null && check(space.outerId, space, space.id).ok) return { ok: true, space: byId(space.id) };
      return { ok: true, space: sendOut(space) };
    });
  }

  function update(space, { isPublic = space.isPublic, bg = space.bg }) {
    const clean = cleanBackground(bg);
    if (clean === undefined || typeof isPublic !== 'boolean') return refuse(400, 'Invalid change');
    sql.set.run(isPublic ? 1 : 0, clean ? JSON.stringify(clean) : null, space.id);
    return { ok: true, space: byId(space.id) };
  }

  const members = (space) => sql.members.all(space.id).map((m) => ({ id: m.id, username: m.username, displayName: m.display_name || m.username }));
  function addMember(space, name) {
    const user = typeof name === 'string' ? stmts.getUserByUsername.get(name.trim().replace(/^@/, '')) : null;
    if (!user) return refuse(404, 'There is no account with this username.');
    if (user.id === space.ownerId) return refuse(400, 'This is your own space.');
    if (sql.members.all(space.id).length >= MAX_MEMBERS) return refuse(409, `You can invite ${MAX_MEMBERS} people at most.`);
    sql.addMember.run(space.id, user.id);
    return { ok: true, space };
  }
  function removeMember(space, name) {
    const member = members(space).find((m) => m.username.toLowerCase() === String(name).toLowerCase());
    if (!member) return refuse(404, 'This person is not on your list.');
    sql.removeMember.run(space.id, member.id);
    return { ok: true, space };
  }

  // Deletes what was given back more than ten minutes ago. Returns how many spaces.
  async function purge(nowMs, limits, isStopped = () => false) {
    for (let n = 0; ; n++) {
      const old = sql.toPurge.get(nowMs - limits.UNDO_WINDOW_MS);
      if (!old || isStopped()) return n;
      for (const _ of clearCanvas(dbCtx, old.home_id, () => {
        sql.empty.run(old.home_id);
        db.prepare('DELETE FROM space_members WHERE space_id = ?').run(old.id);
        db.prepare('DELETE FROM spaces WHERE id = ?').run(old.id);
      })) {
        await pause();
        if (isStopped()) return n;
      }
    }
  }

  // ---- what others may know ----

  function publicSpace(s, userId = null) {
    const { role, draw, place } = access(s, userId);
    return {
      id: s.id, home: s.homeId, outer: s.outerId, name: nameOf(s), owner: s.owner, solid: s.solid, on: s.on, face: s.face, x: s.x, y: s.y, z: s.z, isPublic: s.isPublic, bg: s.bg,
      sheets: [{ face: null, id: s.homeId, strokeCount: stmts.getCanvasById.get(s.homeId).stroke_count, outerZ: dbCtx.spatial.outer.zOf(s.homeId) }, ...getSheetsForRoot(dbCtx, s.homeId)],
      draw, place, ...(role ? { role } : {}),
      ...(role === 'owner' ? { members: members(s).map(({ username, displayName }) => ({ username, displayName })) } : {}),
    };
  }

  const trailOf = (way) => way.slice(0, -1).map((s) => ({ home: s.homeId, name: nameOf(s) }));
  // What the page needs to know to be inside: the way back, and what the person may do
  function inside(space, userId, limits, nowMs) {
    const way = chain(space);
    const home = stmts.getCanvasById.get(space.homeId);
    const used = Math.max(0, home.total_bytes - space.guestBytes);
    const all = room.of(space.mainId, space.ownerId, limits, nowMs);
    return {
      ...publicSpace(space, userId), main: space.mainId, used, others: Math.max(0, all.mine - used), guestBytes: space.guestBytes, trail: trailOf(way),
      room: all.mine + Math.min(all.left, Math.max(0, home.max_bytes - used)), // for all spaces of its owner together
    };
  }

  return {
    all: (mainId) => sql.all.all(mainId).map(shape),
    byId, byHome, list, mainOf, access, chain, barred, noNew, check, prepare, findFree, create, move, sendOut, release, restore, update, addMember, removeMember, members, purge,
    publicSpace, inside, nameOf, unlockedFor, unlocks, room, trail: (space) => trailOf(chain(space)),
    mine: (mainId, userId) => sql.ofPerson.all(mainId, userId).map(shape),
    invited: (mainId, userId) => sql.ofMember.all(mainId, userId).map(shape),
    used: (mainId) => sql.used.get(mainId),
    // The first space a new mark on a sheet would go across
    crossedBy(rootId, on, face, { points, pad, q, box }) {
      const some = sql.near.all(rootId, on, face, box.minx - MOST_FOOT, box.maxx + MOST_FOOT, box.miny - MOST_FOOT, box.maxy + MOST_FOOT);
      const hit = some.find((s) => !isBehind(q, s.z) && touchesSpace(points, pad, s));
      return hit ? byId(hit.id) : null;
    },
    noteGuestMark(space, strokeId, bytes) { sql.addGuestMark.run(strokeId); sql.addGuestBytes.run(bytes, space.id); },
    // A mark came or went. Was it one of a stranger?
    countAgain(homeId, strokeId, bytes) {
      const s = sql.isGuestMark.get(strokeId) && byHome(homeId);
      if (s) sql.addGuestBytes.run(bytes, s.id);
      return Boolean(s);
    },
    // Puts the spaces of an imported canvas back, without their owners
    addImported({ mainId, homeId, outerId, spot, isPublic, bg }, nowMs) {
      const id = Number(sql.insert.run(mainId, homeId, null, '', spot.solid, outerId, spot.on, spot.face, spot.x, spot.y, spot.z, isPublic ? 1 : 0, bg ? JSON.stringify(bg) : null, nowMs).lastInsertRowid);
      sql.setHome.run(id, homeId);
    },
  };
}
