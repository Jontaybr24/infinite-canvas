// "My Drawings" finds what somebody drew, wherever it is, and tells nobody about the drawings of others.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addStroke } from '../src/strokes.js';
import { createSavedPlaces, placeHref } from '../public/js/saved-places.js';
import { line, mark3d, site } from './helpers/space-site.js';

const at = (x, y = 0, extra = {}) => line([[x, y], [x + 30, y + 10]], extra);
const mine = (who, root) => who.call('GET', `/api/canvases/${root}/my-drawings`);

test('own drawings on every face, in the air and in spaces, the newest first', () => site(async ({ app, canvas, visitor }) => {
  const [ann, bob, guest] = [await visitor('ann'), await visitor('bob'), await visitor()];
  assert.deepEqual(await mine(ann, canvas.id), { status: 200, drawings: [], more: false });
  await ann.draw(at(0));
  await ann.draw(at(20, 20));
  await bob.draw(at(10, 10));
  await guest.draw(at(0, 50));
  await ann.draw(at(90000, 0, { face: 'cube-2' }));
  await ann.draw(mark3d('cube', 0, 0));
  const { space } = await ann.place({ solid: 'flat', on: 'flat', face: 0, x: 5000, y: 0, z: 0 });
  await ann.draw(at(0), space.home);

  const { drawings } = await mine(ann, canvas.id);
  assert.deepEqual(drawings.map((d) => [d.solid, d.face, d.marks, d.home]), [
    ['flat', 0, 1, space.home], ['cube', 0, 1, canvas.id], ['cube', 2, 1, canvas.id], ['flat', 0, 2, canvas.id]]);
  assert.ok(drawings[1].view, 'how to look at the one in the air');
  assert.equal(drawings[0].space, "The ann's Flat");
  const two = drawings[3];
  assert.ok(two.bbox.minx < 1 && two.bbox.maxx > 49 && Math.abs(two.x - 25) < 2, JSON.stringify(two.bbox));
  assert.ok(two.picture.length === 2 && two.picture.every(([color, width, ...xy]) => /^#/.test(color) && width >= 1 && xy.every((v) => v >= -1 && v <= 101)));
  assert.equal((await mine(ann, space.home)).drawings.length, 4, 'the same list from inside a space');

  assert.deepEqual((await mine(bob, canvas.id)).drawings.map((d) => d.marks), [1]);
  assert.deepEqual((await mine(guest, canvas.id)).drawings.map((d) => d.marks), [1], 'also without an account');
  assert.equal((await mine(await visitor(), canvas.id)).drawings.length, 0);
  assert.equal((await mine(ann, 999)).status, 404);

  await ann.erase(app.dbCtx.db.prepare('SELECT MIN(id) AS id FROM strokes').get().id);
  assert.equal((await mine(ann, canvas.id)).drawings[3].marks, 1, 'without what was erased');
}));

test('an account keeps its drawings to itself in a shared browser, and has them on another device', () => site(async ({ canvas, visitor }) => {
  const ann = await visitor();
  await ann.draw(at(0)); // before she has an account
  await ann.call('POST', '/api/auth/register', { username: 'ann', password: 'long enough', signArt: false });
  await ann.draw(at(9000));
  assert.equal((await mine(ann, canvas.id)).drawings.length, 2);
  await ann.call('POST', '/api/auth/logout');
  assert.deepEqual((await mine(ann, canvas.id)).drawings.map((d) => Math.round(d.x / 1000)), [0]);
  const phone = await visitor();
  await phone.call('POST', '/api/auth/login', { username: 'ann', password: 'long enough' });
  assert.deepEqual((await mine(phone, canvas.id)).drawings.map((d) => Math.round(d.x / 1000)), [9]);
}));

test('packed marks are found too, and a long list ends with its newest', async () => {
  const clock = { at: Date.now() };
  await site(async ({ app, canvas, visitor }) => {
    const ann = await visitor('ann');
    const userId = app.dbCtx.db.prepare("SELECT id FROM users WHERE username = 'ann'").get().id;
    const put = (i, who) => addStroke(app.dbCtx, {
      canvasId: canvas.id, sessionId: 's', painterKey: 'p', ipKey: 'ip', isMaster: true, nowMs: clock.at, config: app.config, userId: who, payload: at(i * 5000),
    }).stroke.id;
    const ids = Array.from({ length: 520 }, (_, i) => put(i, i % 5 === 0 ? userId : null));
    clock.at += 48 * 3600_000;
    await app.sealer.look();
    assert.ok(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM strokes').get().n < 100, 'they are packed');
    const { drawings, more } = await mine(ann, canvas.id);
    assert.deepEqual([drawings.length, more], [60, true]);
    assert.deepEqual(drawings.slice(0, 3).map((d) => d.id), [ids[515], ids[510], ids[505]]);
    assert.equal((await ann.erase(ids[510])).status, 200);
    assert.deepEqual((await mine(ann, canvas.id)).drawings.slice(0, 2).map((d) => d.id), [ids[515], ids[505]]);
  }, { now: () => clock.at });
});

test('the owner of the site can save places as well', () => site(async ({ canvas, visitor }) => {
  const master = await visitor();
  await master.call('POST', '/api/auth/login', { username: 'master', password: 'pw' });
  assert.deepEqual((await master.call('GET', '/api/bookmarks')).bookmarks ?? [], []);
  const { status, bookmark } = await master.call('POST', '/api/bookmarks', { canvasId: canvas.id, x: 5, y: 6, z: 1, label: 'Home' });
  assert.equal(status, 201);
  assert.equal((await master.call('GET', '/api/bookmarks')).bookmarks.length, 1);
  assert.equal((await master.call('DELETE', `/api/bookmarks/${bookmark.id}`)).status, 200);
}));

test('a class of thirty can sign up at once, and not many more', () => site(async ({ visitor }) => {
  const who = await visitor();
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await who.call('POST', '/api/auth/register', { username: `pupil-${i}`, password: 'long enough' })).status);
  assert.deepEqual([statuses.filter((s) => s === 201).length, statuses[30]], [30, 429]);
}));

test('places are kept in this browser without an account, and in the account with one', async () => {
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  const sent = [];
  let signedIn = false;
  const api = async (method, path, body) => {
    sent.push([method, path]);
    if (method === 'GET') return { ok: true, data: { bookmarks: [{ id: 7, canvasId: 1, label: 'Far', x: 9, y: 9, z: 0, solid: 'flat', face: 0, createdAt: 1 }] } };
    return { ok: true, data: { bookmark: { id: 8, ...body, createdAt: 2 } } };
  };
  const make = () => createSavedPlaces({ storage, api, isSignedIn: () => signedIn });
  const spot = { canvasId: 1, solid: 'flat', face: 0, x: 1, y: 2, z: 3 };
  assert.deepEqual(await make().list(), []);
  assert.equal((await make().add(spot, 'Tree')).ok, true);
  assert.deepEqual((await make().list()).map((p) => [p.label, p.x, p.z]), [['Tree', 1, 3]]);
  assert.equal(sent.length, 0);

  signedIn = true;
  assert.deepEqual((await make().list()).map((p) => p.label), ['Tree', 'Far'], 'both, when somebody signs in later');
  await make().add(spot, 'Sea');
  const [tree] = await make().list();
  await make().remove(tree);
  await make().remove({ id: 7 });
  assert.deepEqual(sent.filter(([m]) => m !== 'GET'), [['POST', '/api/bookmarks'], ['DELETE', '/api/bookmarks/7']]);
  signedIn = false;
  assert.deepEqual(await make().list(), []);
  for (const bad of ['{', '5', '[null, {"x": "1"}]']) { kept.set('ic_places', bad); assert.deepEqual(await make().list(), [], bad); }
  const broken = createSavedPlaces({ storage: { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } }, api, isSignedIn: () => false });
  assert.equal((await broken.add(spot, 'x')).ok, false);

  assert.equal(placeHref({ ...spot, canvasState: 'open' }), '/?x=1&y=2&z=3');
  assert.match(placeHref({ ...spot, mainId: 4, canvasState: 'closed' }), /^\/gallery\/4\?.*space=1/);
});
