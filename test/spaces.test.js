// Spaces: who may look, draw, erase and place there, where one fits, and who pays.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { closeCanvas, updateCanvas } from '../src/canvases.js';
import { createCanvasImporter, exportCanvas } from '../src/canvas-file.js';
import { openDb } from '../src/db.js';
import { spacesFor } from '../src/spaces.js';
import { removeStrokes, restoreStrokes } from '../src/strokes.js';
import { line, mark3d, site } from './helpers/space-site.js';

const spot = (x, y = 0, more = {}) => ({ solid: 'flat', on: 'flat', face: 0, x, y, z: 0, ...more });
const FREE = spot(5000);
const count = (db, sql, ...args) => db.prepare(sql).get(...args).n;

test('who may draw, erase and place a space inside', () => site(async ({ visitor }) => {
  const [ann, bob, cem, guest] = [await visitor('ann'), await visitor('bob'), await visitor('cem'), await visitor()];
  assert.equal((await guest.place(FREE)).status, 401);
  const { status, space } = await ann.place(FREE);
  assert.equal(status, 201);
  assert.equal(space.name, "The ann's Flat");
  const draw = (who, x = 0) => who.draw(line([[x, 0], [x + 30, 10]]), space.home).then((r) => r.status);
  const inner = (who) => who.place(spot(0, -300, { z: 3 }), space.home);

  // Everybody sees it, only Ann draws
  assert.equal((await guest.spaces())[0].home, space.home);
  assert.equal((await guest.inside(space)).draw, false);
  assert.deepEqual([await draw(ann), await draw(bob), await draw(guest)], [201, 403, 403]);
  assert.equal((await inner(bob)).status, 403);

  // On the list Bob may do everything, also erase what Ann drew
  assert.equal((await bob.call('POST', `/api/spaces/${space.id}/members`, { username: 'bob' })).status, 403, 'only the owner invites');
  assert.equal((await ann.call('POST', `/api/spaces/${space.id}/members`, { username: '@Bob' })).status, 200);
  assert.equal((await bob.inside(space)).role, 'member');
  assert.equal((await ann.inside(space)).members.length, 1);
  assert.equal((await bob.inside(space)).members, undefined, 'the list is only for the owner');
  assert.equal(await draw(bob, 100), 201);
  const byAnn = (await ann.draw(line([[200, 0], [230, 10]]), space.home)).stroke.id;
  assert.equal((await cem.erase(byAnn)).status, 403);
  assert.equal((await bob.erase(byAnn)).status, 200);

  // A space inside belongs to its owner alone
  const mine = (await inner(bob)).space;
  assert.ok(mine);
  assert.equal(await ann.draw(line([[0, 0], [30, 10]]), mine.home).then((r) => r.status), 403);
  const byBob = (await bob.draw(line([[0, 0], [30, 10]]), mine.home)).stroke.id;
  assert.equal((await ann.erase(byBob)).status, 403);
  assert.deepEqual((await ann.inside(mine)).trail.map((t) => t.home), [space.home]);

  // Off the list: what is there stays, new drawings stop, and so does erasing
  const bobs = (await bob.draw(line([[300, 0], [330, 10]]), space.home)).stroke.id;
  assert.equal((await ann.call('DELETE', `/api/spaces/${space.id}/members/bob`)).status, 200);
  assert.equal(await draw(bob, 400), 403);
  assert.equal((await bob.erase(bobs)).status, 200, 'his own mark for ten minutes');
  assert.equal((await bob.spaces(space.home)).length, 1);

  // Public: everybody draws, erases only their own, and places with an account
  assert.equal((await ann.call('PATCH', `/api/spaces/${space.id}`, { isPublic: true })).status, 200);
  const byGuest = (await guest.draw(line([[500, 0], [530, 10]]), space.home)).stroke.id;
  assert.equal((await cem.erase(byGuest)).status, 403);
  assert.equal((await guest.place(spot(600, 0, { z: 3 }), space.home)).status, 401);
  assert.equal((await cem.place(spot(600, 0, { z: 3 }), space.home)).status, 201);
  assert.equal((await ann.erase(byGuest)).status, 200);
  assert.equal((await ann.call('PATCH', `/api/spaces/${space.id}`, { isPublic: false })).status, 200);
  assert.equal(await draw(guest, 700), 403);

  // The host may send a guest's space away; it keeps what is in it
  assert.equal((await cem.call('POST', `/api/spaces/${mine.id}/out`)).status, 403);
  assert.equal((await ann.call('POST', `/api/spaces/${mine.id}/out`)).status, 200);
  const list = (await bob.mine()).spaces;
  assert.equal(list[0].outer, null);
  assert.equal(list[0].sheets[0].strokeCount, 1);
  assert.equal((await bob.move(mine, spot(9000))).status, 200);
}));

test('a space never lies on a drawing, on another space, in the middle, or inside itself', () => site(async ({ app, canvas, visitor }) => {
  const [ann, bob, guest] = [await visitor('ann'), await visitor('bob'), await visitor()];
  await guest.draw(line([[5100, 100], [5160, 130]]));
  const seen = await ann.check(FREE);
  assert.equal(seen.reason, 'drawings');
  assert.equal(seen.marks.length, 1);
  assert.equal((await ann.place(FREE)).status, 409);
  assert.equal((await ann.check(spot(0))).reason, 'center');
  assert.equal((await ann.check(spot(1600))).reason, 'center');

  // Much larger paint is background, and so it may go over a space later
  const wide = (y) => { const l = line([[0, 0], [5000, 0]]); return { ...l, ox: 0, oy: y, q: 2, width: 600 / 2 }; };
  assert.equal((await guest.draw({ ...wide(3000), width: 300 })).status, 201);
  assert.equal((await ann.check(spot(5000, 3000))).ok, true, 'drawn four steps further out');
  assert.equal((await ann.check(spot(5000, 3000, { z: 0 }))).ok, true);

  const free = await ann.check(FREE, 'free');
  assert.ok((await ann.check(free.place)).ok);
  const { space } = await ann.place(free.place);
  assert.ok(space);
  assert.equal((await ann.place(spot(20000))).reason, 'one', 'one of each shape');
  assert.equal((await bob.check(free.place)).reason, 'space');
  assert.equal((await bob.place({ ...free.place, solid: 'cube' })).reason, 'locked');

  // Nobody draws across it any more, also not its owner, but large paint passes under it
  const { x, y } = free.place;
  const across = line([[x - 300, y], [x + 300, y]]);
  for (const who of [ann, guest]) assert.equal((await who.draw(across)).reason, 'space');
  assert.equal((await guest.draw(wide(y))).status, 201);
  assert.equal((await guest.draw(line([[x - 300, y + 400], [x + 300, y + 400]]))).status, 201);

  // Marks of the 3D brush count where the face shows them
  const cube = { on: 'cube', face: 0 };
  assert.ok((await bob.check(spot(5000, 0, cube))).ok);
  await guest.draw(mark3d('cube', 5000, 0));
  assert.equal((await bob.check(spot(5000, 0, cube))).reason, 'drawings');

  // Moving it a little is no collision with itself
  assert.equal((await ann.move(space, { ...free.place, x: x + 1 })).status, 200);
  assert.equal((await ann.move(space, spot(0, 0, { z: 2 }), space.home)).reason, 'self');

  // Two on the same spot: one wins
  const [cem, dan] = [await visitor('cem'), await visitor('dan')];
  const both = await Promise.all([cem, dan].map((p) => p.place(spot(-9000))));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  const rules = spacesFor(app.dbCtx);
  const a = rules.byId(space.id);
  assert.equal(rules.mainOf(a.homeId), canvas.id);
}));

test('five deep and no deeper, and closing reaches the innermost', () => site(async ({ app, canvas, visitor }) => {
  const people = [];
  for (const name of ['p-one', 'p-two', 'p-three', 'p-four', 'p-five', 'p-six']) people.push(await visitor(name));
  const nets = app.dbCtx.db.prepare('UPDATE spaces SET ip_key = id'); // as if from different networks
  let root = canvas.id;
  const made = [];
  for (const [i, p] of people.entries()) {
    const at = i === 0 ? FREE : spot(0, 0, { z: 2 });
    const seen = await p.check(at, 'check', root);
    const res = await p.place(at, root);
    nets.run();
    if (i === 5) {
      assert.equal(res.reason, 'deep');
      assert.deepEqual([seen.ok, seen.reason, seen.error, seen.marks], [false, 'deep', res.error, []], 'it does not look free before');
      const free = await p.check(at, 'free', root);
      assert.deepEqual([free.place, free.reason, free.error], [null, 'deep', res.error]);
      break;
    }
    assert.equal(seen.ok, true);
    assert.equal(res.status, 201, res.error);
    await p.call('PATCH', `/api/spaces/${res.space.id}`, { isPublic: true });
    made.push(res.space);
    root = res.space.home;
  }
  const last = made[4];
  assert.equal((await people[5].inside(last)).trail.length, 4);
  // The third takes the two inside along: 1 + 3 is fine at the top, not at the bottom of another five
  const other = (await people[5].place(spot(9000))).space;
  nets.run();
  await people[5].call('PATCH', `/api/spaces/${other.id}`, { isPublic: true });
  const taking = (s, root) => people[made.indexOf(s)].check({ ...spot(0, 0, { z: 2 }), move: s.id }, 'check', root);
  assert.equal((await taking(made[1], other.home)).ok, true, '1 + 4');
  assert.equal((await taking(made[0], other.home)).reason, 'deep', '1 + 5');
  assert.equal((await taking(made[2], last.home)).reason, 'self');
  const soon = Date.now() + 60_000;
  updateCanvas(app.dbCtx, canvas.id, { title: 'New', closesAt: soon }, Date.now(), app.config.limits);
  const home = app.dbCtx.stmts.getCanvasById.get(last.home);
  assert.equal(home.closes_at, soon);
  await people[4].draw(line([[0, 0], [30, 10]], { face: 'cube-1' }), last.home);
  assert.throws(() => closeCanvas(app.dbCtx, last.home, 'master', Date.now(), app.config.limits), /not found/);
  closeCanvas(app.dbCtx, canvas.id, 'master', Date.now(), app.config.limits);
  assert.equal(count(app.dbCtx.db, "SELECT COUNT(*) AS n FROM canvases WHERE state = 'open'"), 0);
  assert.equal((await people[4].draw(line([[0, 0], [30, 10]]), last.home)).status, 409);
  assert.equal((await people[4].call('PATCH', `/api/spaces/${last.id}`, { isPublic: false })).status, 409);
  const { canvases } = await people[0].call('GET', '/api/canvases');
  assert.equal(canvases.length, 1, 'spaces are no canvases of the Gallery');
  assert.equal((await people[0].call('GET', '/api/state')).canvas.id, canvas.id);
}));

test('a space is given back, comes back for ten minutes, and then makes room', async () => {
  let now = Date.now();
  await site(async ({ app, canvas, visitor }) => {
    const { dbCtx, config } = app;
    const [ann, bob] = [await visitor('ann'), await visitor('bob')];
    const { space } = await ann.place(FREE);
    await ann.call('PATCH', `/api/spaces/${space.id}`, { isPublic: true, bg: { type: 'color', colors: ['#ffeecc'] } });
    await ann.draw(line([[0, 500], [30, 510]]), space.home);
    await ann.draw(line([[0, 500], [30, 510]], { face: 'flat-space', view: mark3d('flat', 0, 0).view }), space.home);
    const inner = (await bob.place(spot(0, 0, { z: 2 }), space.home)).space;
    await bob.draw(line([[0, 0], [30, 10]]), inner.home);

    assert.equal((await bob.call('DELETE', `/api/spaces/${space.id}`)).status, 403);
    assert.equal((await ann.call('DELETE', `/api/spaces/${space.id}`)).status, 200);
    assert.equal((await bob.spaces()).length, 0);
    assert.equal((await bob.call('GET', `/api/canvases/${space.home}`)).status, 404);
    assert.equal((await ann.draw(line([[0, 0], [30, 10]]), space.home)).status, 409);
    assert.equal((await ann.call('POST', `/api/spaces/${space.id}/restore`)).status, 200);
    const back = (await bob.spaces())[0];
    assert.deepEqual([back.x, back.bg.colors[0], back.isPublic], [5000, '#ffeecc', true]);

    // Something else lies there by now: back to the list
    await ann.call('DELETE', `/api/spaces/${space.id}`);
    assert.equal((await bob.draw(line([[5000, 0], [5030, 10]]))).status, 201);
    await ann.call('POST', `/api/spaces/${space.id}/restore`);
    assert.equal((await ann.mine()).spaces[0].outer, null);

    await ann.call('DELETE', `/api/spaces/${space.id}`);
    assert.equal(await spacesFor(dbCtx).purge(now, config.limits), 0, 'not yet');
    now += config.limits.UNDO_WINDOW_MS + 1000;
    assert.equal((await ann.call('POST', `/api/spaces/${space.id}/restore`)).reason, 'late');
    assert.equal(await spacesFor(dbCtx).purge(now, config.limits), 1);
    assert.equal(dbCtx.stmts.getCanvasById.get(space.home), undefined);
    assert.equal(count(dbCtx.db, 'SELECT COUNT(*) AS n FROM strokes WHERE canvas_id NOT IN (SELECT id FROM canvases)'), 0);
    assert.equal(count(dbCtx.db, 'SELECT COUNT(*) AS n FROM strokes_space'), 0);
    const mine = (await bob.mine()).spaces[0];
    assert.deepEqual([mine.outer, mine.sheets[0].strokeCount], [null, 1], 'the space inside went back to its owner');
    assert.equal((await ann.place(spot(-5000))).status, 201);
    assert.ok(canvas.id);
  }, { now: () => now });
});

test('the owner pays with room, strangers with ink, and nobody uses up the room of others', () => site(async ({ app, canvas, visitor }) => {
  const { dbCtx } = app;
  const { db } = dbCtx;
  const [ann, guest] = [await visitor('ann'), await visitor()];
  const { space } = await ann.place(FREE);
  await ann.call('PATCH', `/api/spaces/${space.id}`, { isPublic: true });
  const row = () => db.prepare('SELECT s.guest_bytes AS guests, c.total_bytes AS total FROM spaces s JOIN canvases c ON c.id = s.home_id').get();
  const inkOf = async (who) => (await who.call('GET', '/api/state')).me.strokesLeft;
  const long = (y) => line(Array.from({ length: 200 }, (_, i) => [i * 3, y + (i % 7)]), { width: 9 });

  const before = await inkOf(ann);
  await ann.draw(long(0), space.home);
  assert.equal(await inkOf(ann), before, 'no ink and no daily limit');
  const own = row().total;
  assert.equal(row().guests, 0);
  const guestBefore = await inkOf(guest);
  const marks = [];
  for (let i = 1; i <= 8; i++) marks.push((await guest.draw(long(i * 30), space.home)).stroke.id);
  assert.equal(await inkOf(guest), guestBefore - 8);
  assert.equal(row().total - row().guests, own);

  // Undone, removed, restored and packed marks keep the sums right
  await guest.erase(marks.pop());
  const { limits } = app.config;
  removeStrokes(dbCtx, { ids: marks.slice(0, 2), nowMs: Date.now(), limits });
  assert.equal(row().total - row().guests, own);
  restoreStrokes(dbCtx, { ids: marks.slice(0, 2), nowMs: Date.now(), limits });
  assert.equal(row().total - row().guests, own);
  assert.equal(dbCtx.tx(() => dbCtx.marks.seal(space.home, Date.now() + 1000, 1)), 8);
  assert.ok(row().total < own, 'packed');
  assert.ok(Math.abs(row().guests / row().total - 7 / 8) < 0.01);
  dbCtx.tx(() => dbCtx.marks.takeOut(marks));
  assert.ok(row().total - row().guests < own);

  // A full space refuses, and nothing closes. Its guests pay with the room of the big canvas
  db.prepare('UPDATE canvases SET max_bytes = ? WHERE id = ?').run(row().total - row().guests + 10, space.home);
  assert.equal((await ann.draw(long(900), space.home)).reason, 'space_full');
  assert.equal((await guest.draw(long(930), space.home)).status, 201);
  db.prepare('UPDATE canvases SET max_bytes = 2000 WHERE id = ?').run(canvas.id);
  assert.equal((await guest.draw(long(960), space.home)).reason, 'space_full');
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM canvases WHERE state = 'closed'"), 0);
}));

test('the master has as many spaces as they like, everybody else one', () => site(async ({ app, canvas, visitor }) => {
  const [master, ann] = [await visitor(), await visitor('ann')];
  for (const name of ['bob', 'cem']) assert.equal((await (await visitor(name)).place(spot(name === 'bob' ? -5000 : -9000))).status, 201);
  await ann.place(spot(-13000));
  // A family or a small group fits behind one address: ten people, not eleven
  for (let i = 4; i <= 9; i++) assert.equal((await (await visitor(`person-${i}`)).place(spot(-5000, i * 4000))).status, 201);
  const dan = await visitor('dan');
  assert.equal((await dan.check(spot(5000))).ok, true, 'the tenth');
  // Somebody else is faster. Put in directly, as one network makes ten accounts in 15 minutes at most
  const { db } = app.dbCtx;
  const tenth = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, created_at) VALUES ('tenth', 'Tenth', 'x', ?)").run(Date.now()).lastInsertRowid);
  const { ip_key: ipKey } = db.prepare('SELECT ip_key FROM spaces LIMIT 1').get();
  assert.equal(spacesFor(app.dbCtx).create({ id: canvas.id, state: 'open' }, spot(-5000, 40000), { userId: tenth, ipKey }, app.config.limits, Date.now()).ok, true);
  const refused = await dan.place(spot(5000));
  for (const what of ['check', 'free']) {
    const seen = await dan.check(spot(5000), what);
    assert.deepEqual([refused.reason, seen.ok, seen.reason, seen.error, seen.place], ['network', false, 'network', refused.error, null], 'it does not look free before');
  }
  const anns = (await ann.mine()).spaces[0];
  assert.equal((await ann.check({ ...spot(-13001), move: anns.id })).ok, true, 'moving needs no new room');
  await master.call('POST', '/api/auth/login', { username: 'master', password: 'pw' });
  const empty = await master.mine();
  assert.deepEqual([empty.status, empty.spaces, empty.unlimited], [200, [], true], 'the list opens before there is a first space');
  // Faster than others may, and although ten people of this network have one
  const made = [];
  for (let i = 0; i < 25; i++) {
    const res = await master.place(spot(5000 + i * 3000));
    assert.equal(res.status, 201, res.error);
    made.push(res.space);
  }
  const mine = await master.mine();
  assert.deepEqual([mine.spaces.length, mine.unlimited], [25, true]);
  assert.equal((await master.place(spot(5000))).reason, 'taken', 'but never on top of each other');
  assert.equal((await master.place(spot(0, 0, { z: 2 }), made[0].home)).status, 201, 'also inside one of them');

  for (const s of made.slice(0, 20)) assert.equal((await master.call('DELETE', `/api/spaces/${s.id}`)).status, 200);
  for (const s of made.slice(0, 2)) assert.equal((await master.call('POST', `/api/spaces/${s.id}/restore`)).status, 200);
  assert.equal((await master.place(spot(5000 + 5 * 3000))).status, 201);
  assert.equal((await master.call('POST', `/api/spaces/${made[7].id}/restore`)).status, 200, 'a new one does not end the undo of others');
  assert.equal((await master.mine()).spaces.length, 10);

  const own = await ann.mine();
  assert.deepEqual([own.spaces.length, own.unlimited], [1, undefined]);
  assert.equal((await ann.place(spot(-20000))).reason, 'one');
  assert.ok(app);
}));

test('a canvas without room for new spaces says so before one is placed', () => site(async ({ app, visitor }) => {
  const [ann, bob] = [await visitor('ann'), await visitor('bob')];
  const { space } = await ann.place(FREE);
  app.dbCtx.db.prepare('UPDATE canvases SET total_bytes = ? WHERE id = ?').run(app.config.limits.SPACES_MAX_BYTES, space.home);
  const refused = await bob.place(spot(9000));
  for (const what of ['check', 'free']) {
    const seen = await bob.check(spot(9000), what);
    assert.deepEqual([refused.reason, seen.ok, seen.reason, seen.error, seen.place], ['room', false, 'room', refused.error, null]);
  }
  assert.equal((await ann.check({ ...spot(9000), move: space.id })).ok, true, 'what is there already may move');
}));

test('a database from before, in which everybody had one space at most, lets the master have more', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-spaces-old-'));
  try {
    const old = openDb(dir);
    old.db.exec('CREATE UNIQUE INDEX idx_spaces_one_each ON spaces(main_id, owner_id, solid) WHERE removed_at IS NULL');
    old.db.close();
    const now = openDb(dir);
    assert.equal(count(now.db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'idx_spaces_one_each'"), 0);
    now.db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reports and hidden drawings in a space reach the moderators of its canvas', () => site(async ({ app, canvas, visitor }) => {
  const [ann, guest] = [await visitor('ann'), await visitor()];
  const { space } = await ann.place(FREE);
  const { stroke } = await ann.draw(line([[0, 0], [300, 90]]), space.home);
  assert.equal((await guest.call('POST', '/api/reports', { strokeId: stroke.id, reason: 'hate' })).status, 201);
  const master = await visitor();
  await master.call('POST', '/api/auth/login', { username: 'master', password: 'pw' });
  const reports = await master.call('GET', `/admin/api/canvases/${canvas.id}/reports`);
  assert.equal(reports.reports.length, 1);
  assert.equal(reports.reports[0].rootId, space.home);
  app.dbCtx.stmts.markStrokeNsfw.run(stroke.id, space.home);
  const list = (await master.call('GET', `/admin/api/canvases/${canvas.id}/spaces`)).spaces;
  assert.equal(list[0].owner, 'The ann');
  assert.equal((await master.call('POST', `/admin/api/spaces/${space.id}/out`)).status, 200);
  assert.equal((await guest.spaces()).length, 0);
  assert.equal((await master.call('DELETE', `/admin/api/spaces/${space.id}`)).status, 200);
  assert.equal((await ann.call('POST', `/api/spaces/${space.id}/restore`)).reason, 'moderated');
  assert.equal((await ann.draw(line([[0, 0], [30, 9]]), space.home)).status, 409);
}));

test('spaces travel with a canvas file, and a file that breaks off leaves nothing', () => site(async ({ app, canvas, visitor }) => {
  const { dbCtx, config } = app;
  const [ann, bob] = [await visitor('ann'), await visitor('bob')];
  const { space } = await ann.place(FREE);
  await ann.call('PATCH', `/api/spaces/${space.id}`, { isPublic: true, bg: { type: 'color', colors: ['#ffeecc'] } });
  await ann.draw(line([[0, 500], [30, 510]], { face: 'cube-2' }), space.home);
  const inner = (await bob.place(spot(0, 0, { z: 2.5 }), space.home)).space;
  await bob.draw(line([[0, 0], [30, 10]]), inner.home);
  closeCanvas(dbCtx, canvas.id, 'master', Date.now(), config.limits);
  const chunks = [];
  for await (const c of exportCanvas(dbCtx, dbCtx.stmts.getCanvasById.get(canvas.id))) chunks.push(c);
  const text = chunks.join('');
  const importer = createCanvasImporter(dbCtx, config.limits);
  const { rootId } = await importer.run([gzipSync(text)]);
  const [copy] = await bob.spaces(rootId);
  const { id, home, outer, owner, name, ...rest } = copy;
  assert.deepEqual([owner, name, outer], [null, 'Flat Space', rootId]);
  assert.ok(id !== space.id && home !== space.home);
  assert.deepEqual([rest.x, rest.z, rest.isPublic, rest.bg.colors, rest.sheets.map((s) => [s.face, s.strokeCount])], [5000, 0, true, ['#ffeecc'], [[null, 0], ['cube-2', 1]]]);
  const [deep] = await bob.spaces(home);
  assert.deepEqual([deep.z, deep.sheets[0].strokeCount], [2.5, 1]);

  const before = count(dbCtx.db, 'SELECT COUNT(*) AS n FROM canvases');
  const cut = text.trim().split('\n').slice(0, -1).join('\n');
  await assert.rejects(importer.run([gzipSync(`${cut}\n`)]), /not complete/);
  assert.equal(count(dbCtx.db, 'SELECT COUNT(*) AS n FROM canvases'), before);
  assert.equal(count(dbCtx.db, 'SELECT COUNT(*) AS n FROM spaces'), 4);
}));
