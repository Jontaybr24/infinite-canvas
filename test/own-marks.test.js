// People with an account erase all of their own marks, however old; nobody learns whose the others are.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addStroke } from '../src/strokes.js';
import { createOwnMarks } from '../public/js/own-marks.js';
import { line, mark3d, site } from './helpers/space-site.js';

const HOUR = 3600_000;
const spot = (x, y) => line([[x, y], [x + 30, y + 10]]);

test('an account erases its old marks, also from another device; everybody else keeps to ten minutes', async () => {
  const clock = { at: Date.now() };
  await site(async ({ app, canvas, visitor }) => {
    const [ann, bob, guest] = [await visitor('ann'), await visitor('bob'), await visitor()];
    const flat = (await ann.draw(spot(0, 0))).stroke.id;
    const air = (await ann.draw(mark3d('cube', 0, 0))).stroke.id;
    const fresh = (await guest.draw(spot(0, 100))).stroke.id;
    const byGuest = (await guest.draw(spot(0, 200))).stroke.id;
    assert.equal((await guest.erase(fresh)).status, 200);
    const ink = () => app.dbCtx.db.prepare('SELECT SUM(ink) AS n FROM ink_by_person WHERE user_id > 0').get().n;
    assert.ok(ink() > 0);
    clock.at += 48 * HOUR;

    const own = (who) => who.call('GET', `/api/strokes/own?ids=${[flat, air, byGuest, 999999, 'x'].join(',')}`).then((r) => r.ids);
    assert.deepEqual(await own(ann), [flat, air]);
    assert.deepEqual([await own(bob), await own(guest)], [[], []], 'nobody hears about the marks of others');
    for (const who of [bob, guest]) assert.equal((await who.erase(flat)).status, 403);
    assert.equal((await guest.erase(byGuest)).status, 403, 'without an account ten minutes');

    const phone = await visitor();
    assert.equal((await phone.erase(flat)).status, 403);
    assert.equal((await phone.call('POST', '/api/auth/login', { username: 'ann', password: 'long enough' })).status, 200);
    assert.equal((await phone.erase(flat)).status, 200);
    assert.equal((await ann.erase(air)).status, 200);
    assert.deepEqual(await own(ann), []);
    assert.equal((await ann.erase(flat)).status, 404);
    assert.equal(ink(), 0, 'erased ink opens no shapes');
    assert.equal(app.dbCtx.stmts.getCanvasById.get(canvas.id).total_strokes, 1);
  }, { now: () => clock.at });
});

test('packed marks too, and none on a closed canvas', async () => {
  const clock = { at: Date.now() };
  await site(async ({ app, canvas, visitor }) => {
    const ann = await visitor('ann');
    const userId = app.dbCtx.db.prepare("SELECT id FROM users WHERE username = 'ann'").get().id;
    const ids = Array.from({ length: 520 }, (_, i) => addStroke(app.dbCtx, {
      canvasId: canvas.id, sessionId: 's', painterKey: 'p', ipKey: 'ip', isMaster: true, nowMs: clock.at, config: app.config,
      userId: i % 2 ? userId : null, payload: spot((i % 40) * 40, Math.floor(i / 40) * 20),
    }).stroke.id);
    clock.at += 48 * HOUR;
    await app.sealer.look();
    assert.ok(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM strokes').get().n < 100, 'they are packed');
    assert.deepEqual((await ann.call('GET', `/api/strokes/own?ids=${ids.slice(0, 4)}`)).ids, [ids[1], ids[3]]);
    assert.equal((await ann.erase(ids[0])).status, 403);
    assert.equal((await ann.erase(ids[1])).status, 200);
    assert.deepEqual((await ann.call('GET', `/api/strokes/own?ids=${ids.slice(0, 4)}`)).ids, [ids[3]]);
    app.dbCtx.db.prepare("UPDATE canvases SET state = 'closed', closed_at = ? WHERE id = ?").run(clock.at, canvas.id);
    assert.equal((await ann.erase(ids[3])).status, 409);
  }, { now: () => clock.at });
});

test('the page asks once about each mark, and not at all without an account', async () => {
  const asked = [];
  let signedIn = false;
  const own = createOwnMarks({ isSignedIn: () => signedIn, fetchOwn: async (ids) => { asked.push(ids); return asked.length === 1 ? { ok: false } : { ok: true, data: { ids: ids.filter((id) => id % 2) } }; } });
  assert.deepEqual(await own.find([1, 2]), []);
  assert.equal(asked.length, 0);
  signedIn = true;
  assert.deepEqual(await own.find([1]), [], 'no answer');
  assert.deepEqual(await Promise.all([own.find([1, 2, null]), own.find([2, 1, 3])]), [[1], [1, 3]]);
  assert.deepEqual(await own.find([1, 2, 3]), [1, 3]);
  assert.deepEqual(asked, [[1], [1, 2], [3]]);
  assert.deepEqual([own.has(1), own.has(2)], [true, false]);
  signedIn = false;
  assert.equal(own.has(1), false);
});
