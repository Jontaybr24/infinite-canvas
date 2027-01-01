// Shapes that open with ink, the room that grows, and how the ink of the public canvas is shared out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../src/config.js';
import { inkLimits } from '../src/ink-pace.js';
import { priceOf } from '../src/space-unlocks.js';
import { spacesFor } from '../src/spaces.js';
import { removeStrokes, restoreStrokes } from '../src/strokes.js';
import { line, site } from './helpers/space-site.js';

const spot = (x, y = 0, more = {}) => ({ solid: 'flat', on: 'flat', face: 0, x, y, z: 0, ...more });
const MB = 1024 * 1024;
const userId = (app, name) => app.dbCtx.db.prepare('SELECT id FROM users WHERE username = ?').get(name).id;
// As if somebody had drawn so much on a sheet
const giveInk = (app, sheet, user, ink) => app.dbCtx.db.prepare(`INSERT INTO ink_by_person VALUES (?, ?, ?)
  ON CONFLICT DO UPDATE SET ink = ink + excluded.ink`).run(sheet, user, ink);

test('the prices of the design', () => {
  const table = (share) => ['tetrahedron', 'cube', 'octahedron', 'dodecahedron', 'icosahedron'].map((s) => priceOf(s, share, LIMITS) / 1e6);
  assert.deepEqual(table(0), [2, 3, 4, 6, 10]);
  assert.deepEqual(table(1), [4, 6, 8, 12, 20]);
});

test('ink opens the next shape, twice as fast in the own space, and erased marks do not count', () => site(async ({ app, canvas, visitor }) => {
  const [ann, bob] = [await visitor('ann'), await visitor('bob')];
  const id = userId(app, 'ann');
  const next = async () => (await ann.mine()).next;
  const mark = line([[3000, 3000], [3300, 3000]], { width: 20 });
  assert.deepEqual(await next(), { solid: 'tetrahedron', have: 0, price: 4e6, least: 2e6 });
  assert.equal((await ann.place(spot(5000, 0, { solid: 'tetrahedron' }))).reason, 'locked');

  // The mark counts, and not any more once it is undone, removed, or packed and removed
  const { stroke } = await ann.draw(mark);
  const { ink } = app.dbCtx.db.prepare('SELECT ink FROM strokes').get();
  assert.equal((await next()).have, Math.round(ink));
  await ann.erase(stroke.id);
  assert.equal((await next()).have, 0);
  const second = (await ann.draw(mark)).stroke.id;
  app.dbCtx.tx(() => app.dbCtx.marks.seal(canvas.id, Date.now() + 1000, 1));
  app.dbCtx.tx(() => app.dbCtx.marks.takeOut([second]));
  const { limits } = app.config;
  removeStrokes(app.dbCtx, { ids: [second], nowMs: Date.now(), limits });
  assert.equal((await next()).have, 0);
  restoreStrokes(app.dbCtx, { ids: [second], nowMs: Date.now(), limits });
  assert.ok(Math.abs((await next()).have / ink - 1) < 0.01, 'packing rounds a little');
  await ann.erase(second);

  // In her own space twice, in the space of somebody else once
  const { space } = await ann.place(spot(5000));
  await ann.draw(mark, space.home);
  assert.equal((await next()).have, Math.round(ink * 2));
  const his = (await bob.place(spot(-5000))).space;
  await bob.call('POST', `/api/spaces/${his.id}/members`, { username: 'ann' });
  await ann.draw(mark, his.home);
  assert.equal((await next()).have, Math.round(ink * 3));

  // Using the face makes the next shape cheaper
  giveInk(app, space.home, id, 20_000);
  assert.equal((await next()).price, 2e6);
  giveInk(app, canvas.id, id, 1_950_000);
  const opened = await ann.draw(line([[3000, 3500], [3300, 3500]], { width: 20 }));
  assert.deepEqual(opened.unlocked, ['tetrahedron'], 'told with the mark that did it');
  const rest = await next();
  assert.equal(rest.solid, 'cube');
  assert.ok(rest.have < 100_000, 'the price was paid');

  // One of each, and the new one starts out empty
  const tetra = (await ann.place(spot(9000, 0, { solid: 'tetrahedron' }))).space;
  assert.equal(tetra.name, "The ann's Tetrahedron");
  assert.equal((await ann.place(spot(13000, 0, { solid: 'tetrahedron' }))).reason, 'one');
  assert.equal((await ann.place(spot(13000, 0, { solid: 'cube' }))).reason, 'locked');
  assert.equal((await next()).price, Math.round(3e6 * (1 + 4 / 5)));
  await ann.draw(line([[0, 0], [30, 10]], { face: 'tetrahedron-front' }), tetra.home);

  // It stays open, whatever is erased
  app.dbCtx.db.prepare('DELETE FROM ink_by_person').run();
  assert.deepEqual((await ann.mine()).unlocked, ['flat', 'tetrahedron']);
  assert.equal((await next()).have, 0);
}));

test('the master may place every shape', () => site(async ({ visitor }) => {
  const master = await visitor();
  await master.call('POST', '/api/auth/login', { username: 'master', password: 'pw' });
  const mine = await master.mine();
  assert.equal(mine.unlocked.length, 6);
  assert.equal(mine.next, undefined);
  for (const [i, solid] of mine.unlocked.entries()) assert.equal((await master.place(spot(5000 + i * 3000, 0, { solid }))).status, 201, solid);
}));

test('ink from before v2.1 is counted once, also in packed marks', () => site(async ({ app, canvas, visitor }) => {
  const [ann, guest] = [await visitor('ann'), await visitor()];
  for (const y of [0, 50, 100]) await ann.draw(line([[3000, y], [3300, y]]));
  await guest.draw(line([[3000, 200], [3300, 200]]));
  const { db } = app.dbCtx;
  const have = async () => (await ann.mine()).next.have;
  const before = await have();
  app.dbCtx.tx(() => app.dbCtx.marks.seal(canvas.id, Date.now() + 1000, 1));
  db.exec("DELETE FROM ink_by_person; DELETE FROM app_meta WHERE key = 'ink_by_person'");
  for (let i = 0; i < 2; i++) spacesFor(app.dbCtx).unlocks.countOld();
  assert.equal(await have(), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ink_by_person').get().n, 1, 'nobody else on the big canvas');
}));

test('2 MB are sure, more is shared out, and nothing drawn is ever taken away', () => site(async ({ app, canvas, visitor }) => {
  const { db } = app.dbCtx;
  const { room } = spacesFor(app.dbCtx);
  const now = Date.now();
  const ann = await visitor('ann');
  const { space } = await ann.place(spot(5000));
  const id = userId(app, 'ann');
  const of = (who = id, at = now) => room.of(canvas.id, who, LIMITS, at);
  const fill = (home, bytes) => db.prepare('UPDATE canvases SET total_bytes = ? WHERE id = ?').run(bytes, home);
  assert.equal(of().allowance, 50 * MB);

  // 250 more people with a space; what they get is worked out from the same table
  const person = db.prepare('INSERT INTO users (username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)');
  const home = db.prepare("INSERT INTO canvases (title, state, started_at, max_bytes, space_id, total_bytes) VALUES ('Space', 'open', 0, ?, 0, 0)");
  const place = db.prepare("INSERT INTO spaces (main_id, home_id, owner_id, solid, created_at) VALUES (?, ?, ?, 'flat', 0)");
  const homes = [];
  const add = (n) => { for (let i = 0; i < n; i++) {
    const u = person.run(`p${homes.length}`, 'P', 'none', now).lastInsertRowid;
    const h = home.run(LIMITS.SPACE_MAX_BYTES).lastInsertRowid;
    place.run(canvas.id, h, u);
    homes.push({ u: Number(u), h: Number(h) });
  } };
  add(249);
  assert.ok(Math.abs(of().allowance / MB - (2 + 200 / 2 / 250)) < 0.01);
  fill(space.home, 30 * MB); // drawn when there were fewer
  assert.equal(of().left, 0);
  assert.equal((await ann.draw(line([[0, 0], [30, 10]]), space.home)).reason, 'space_full');
  assert.equal((await ann.spaces()).length, 1, 'and it stays');

  // Everybody else is still sure of 2 MB, even when all others fill theirs
  add(86);
  for (const { h } of homes.slice(1)) fill(h, 2 * MB);
  assert.ok(of(homes[0].u).left >= 2 * MB);
  assert.ok(of().promised <= LIMITS.SPACES_MAX_BYTES);
  const bob = await visitor('bob');
  assert.equal((await bob.place(spot(-5000))).reason, 'room', 'nobody new when their 2 MB are not there');

  // After 90 days without a visit the unused part is lent out
  for (const { h } of homes) fill(h, 0);
  const later = now + LIMITS.SPACE_QUIET_MS + 1000;
  assert.ok(of(null).promised > 600 * MB);
  assert.equal(of(null, later).promised, 30 * MB);
}));

test('public ink goes by how many usually draw', () => site(async ({ app, visitor }) => {
  const { db } = app.dbCtx;
  const now = Date.now();
  const hour = Math.floor(now / 3_600_000);
  const add = db.prepare('INSERT OR IGNORE INTO ink_hours VALUES (?, ?)');
  const fresh = (people, hours = 30) => {
    db.exec('DELETE FROM ink_hours');
    for (let h = 1; h <= hours; h++) for (let p = 1; p <= people; p++) add.run(hour - h, p);
    return inkLimits(app.dbCtx, { ...LIMITS }, now);
  };
  assert.equal(fresh(20, 10).INK_MAX_SESSION, 1_500_000, 'too few hours to go by');
  assert.equal(fresh(10).INK_MAX_SESSION, 1_500_000);
  assert.equal(fresh(1).INK_MAX_SESSION, 3_000_000);
  const busy = fresh(25);
  assert.deepEqual([busy.INK_MAX_SESSION, busy.SESSION_DAY_STROKES, Math.round(busy.INK_REFILL_PER_SEC * 3600)], [600_000, 240, 600_000]);
  assert.equal(fresh(200).INK_MAX_SESSION, 300_000);
  // Who draws with ink is counted once an hour
  db.exec('DELETE FROM ink_hours');
  const [ann, guest] = [await visitor('ann'), await visitor()];
  const { space } = await ann.place(spot(5000));
  await ann.draw(line([[0, 0], [30, 10]]), space.home);
  const n = () => db.prepare('SELECT COUNT(*) AS n FROM ink_hours').get().n;
  assert.equal(n(), 0, 'not in a space of their own');
  await guest.draw(line([[0, 0], [30, 10]]));
  await guest.draw(line([[0, 20], [30, 30]]));
  assert.equal(n(), 1);
}));
