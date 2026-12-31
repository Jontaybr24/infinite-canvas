// Claimed spaces: which part of the volume they are, who may draw and erase there, and finding a free place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { castMark } from '../public/js/face-cast.js';
import {
  CLAIM_SIZES, OPEN_CENTER, backgroundColorAt, castOffset, claimBox, claimPoly, claimsOverlap, cleanBackground, cleanPlace,
  insidePoly, lineTouches, middleAt, reachesCenter, touchesBody,
} from '../public/shared/claims.js';
import { SOLIDS, sheetKey } from '../public/shared/solids.js';
import { bodyOf, getShape } from '../public/shared/space-layout.js';
import { line, mark3d, site } from './helpers/claim-site.js';

const at = (solid, x, y, r) => ({ solid, x, y, r });

test('a claim is the same part of every face, and its body lies between them', () => {
  for (const solid of SOLIDS) {
    const c = at(solid, 5000, -3000, 256);
    const mid = middleAt(solid, c.x, c.y);
    for (const f of getShape(solid).faces) {
      const poly = claimPoly(c, f.index);
      assert.ok(insidePoly(c.x, c.y, poly), solid);
      const area = Math.abs(poly.reduce((a, [x, y], i) => a + x * poly[(i + 1) % poly.length][1] - y * poly[(i + 1) % poly.length][0], 0)) / 2;
      const first = claimPoly(c, 0);
      assert.ok(Math.abs(area - Math.abs(first.reduce((a, [x, y], i) => a + x * first[(i + 1) % first.length][1] - y * first[(i + 1) % first.length][0], 0)) / 2) < 1);
      // The middle of its body is seen in the middle of the claim on every face
      const [dx, dy] = castOffset(solid, f.index, [c.x, c.y]);
      const dot = (a) => a[0] * mid[0] + a[1] * mid[1] + a[2] * mid[2];
      assert.ok(Math.hypot(dot(f.U) + dx - c.x, dot(f.V) + dy - c.y) < 1e-6);
    }
    assert.ok(touchesBody(mid, 0, c));
    const wall = bodyOf(solid).centerDist * c.r;
    const { n } = bodyOf(solid).faces[0];
    const out = (d) => mid.map((v, k) => v + n[k] * d);
    assert.ok(touchesBody(out(wall - 1), 0, c) && !touchesBody(out(wall + 1), 0, c) && touchesBody(out(wall + 1), 3, c));
    assert.ok(touchesBody([...out(-wall * 9), ...out(wall * 9)], 0, c), 'a line right through it');
  }
});

test('claims never share anything, and the middle of every shape stays open', () => {
  for (const solid of SOLIDS) {
    const a = at(solid, 5000, 5000, 128);
    assert.ok(claimsOverlap(a, at(solid, 5050, 5000, 64)));
    assert.ok(!claimsOverlap(a, at(solid, 7000, 5000, 128)));
    assert.ok(!claimsOverlap(a, at(solid === 'cube' ? 'flat' : 'cube', 5000, 5000, 128)), 'another shape is another place');
    assert.ok(reachesCenter(at(solid, 0, 0, 64)) && reachesCenter(at(solid, OPEN_CENTER, 0, 64)) && !reachesCenter(at(solid, OPEN_CENTER + 6000, 0, 64)));
  }
  assert.ok(!claimsOverlap(at('cube', 5000, 0, 128), at('cube', 5256, 0, 128)), 'side by side is fine');
  assert.ok(lineTouches([{ x: -10, y: 5 }, { x: 20, y: 5 }], 0, [[0, 0], [10, 0], [10, 10], [0, 10]]));
  assert.ok(!lineTouches([{ x: -10, y: 13 }, { x: 20, y: 13 }], 2, [[0, 0], [10, 0], [10, 10], [0, 10]]));
});

test('places and backgrounds are checked', () => {
  assert.deepEqual(cleanPlace({ solid: 'cube', x: 4, y: 5, r: 64, more: 1 }), at('cube', 4, 5, 64));
  for (const bad of [null, {}, at('ball', 1, 1, 64), at('cube', 1.5, 1, 64), at('cube', 1, 1, 65), at('cube', 2 ** 40, 1, 64), at('cube', '1', 1, 64)]) assert.equal(cleanPlace(bad), null);
  assert.deepEqual(cleanBackground({ type: 'linear', colors: ['#AABBCC', '#000000'], angle: 90 }), { type: 'linear', colors: ['#aabbcc', '#000000'], angle: 90 });
  assert.equal(cleanBackground(null), null);
  for (const bad of [{}, { type: 'color', colors: [] }, { type: 'color', colors: ['red'] }, { type: 'linear', colors: ['#000000'], angle: 0 }, { type: 'linear', colors: ['#000000', '#111111'], angle: 7 }, { type: 'radial', colors: Array(9).fill('#000000') }, 5]) assert.equal(cleanBackground(bad), undefined);
  const fade = { type: 'linear', colors: ['#000000', '#ffffff'], angle: 0 };
  assert.deepEqual([-1, 0, 1].map((u) => Math.round(backgroundColorAt(fade, u, 0)[0])), [0, 128, 255]);
});

test('only the owner and invited accounts draw in a claimed space, on all faces and in 3D', () => site(async ({ visitor }) => {
  const [ann, bob, guest] = [await visitor('ann'), await visitor('bob'), await visitor(null)];
  const place = at('cube', 6000, 0, 256);
  assert.equal((await guest.claim(place)).status, 401);
  assert.equal((await ann.claim(at('cube', 100, 0, 64))).status, 409, 'the middle belongs to everybody');
  const { claim } = await ann.claim(place, { type: 'color', colors: ['#ffeeaa'] });
  assert.deepEqual([claim.owner, claim.role, claim.guests], ['The ann', 'owner', []]);
  assert.equal((await ann.claim(at('cube', 9000, 0, 64))).reason, 'one');
  assert.equal((await bob.claim(at('cube', 6200, 0, 64))).status, 409);
  const [seen] = await guest.claims();
  assert.deepEqual([seen.owner, seen.role, seen.guests, seen.bg.colors[0]], ['The ann', undefined, undefined, '#ffeeaa']);

  const inside = getShape('cube').faces.map((f) => line([[5900, 0], [6100, 20]], { face: sheetKey('cube', f.index) }));
  inside.push(line([[5000, 0], [8000, 3]], { face: 'cube-2' }), mark3d('cube', 6000, 0));
  for (const stroke of inside) {
    for (const who of [bob, guest]) assert.deepEqual([(await who.draw(stroke)).reason], ['claimed']);
    assert.equal((await ann.draw(stroke)).status, 201);
  }
  // Right next to it, and at the same place of another shape, everybody draws
  assert.equal((await bob.draw(line([[6300, 0], [6400, 20]], { face: 'cube-2' }))).status, 201);
  assert.equal((await bob.draw(line([[5900, 0], [6100, 20]]))).status, 201);
  assert.equal((await bob.draw(mark3d('cube', 6400, 0))).status, 201);

  assert.equal((await bob.call('POST', `/api/claims/${claim.id}/guests`, { username: 'bob' })).status, 403);
  assert.equal((await ann.call('POST', `/api/claims/${claim.id}/guests`, { username: 'nobody-here' })).status, 404);
  const { claim: shared } = await ann.call('POST', `/api/claims/${claim.id}/guests`, { username: 'BOB' });
  assert.deepEqual(shared.guests, [{ username: 'bob', displayName: 'The bob' }]);
  assert.equal((await bob.claims())[0].role, 'guest');
  assert.equal((await bob.claims())[0].guests, undefined);
  assert.equal((await bob.draw(inside[0])).status, 201);
  assert.equal((await ann.call('DELETE', `/api/claims/${claim.id}/guests/bob`)).status, 200);
  assert.equal((await bob.draw(inside[0])).status, 403);
  assert.equal((await ann.call('PATCH', `/api/claims/${claim.id}`, { bg: { type: 'color', colors: ['no'] } })).status, 400);
  assert.deepEqual((await ann.call('PATCH', `/api/claims/${claim.id}`, { bg: null })).claim.bg, null);
  assert.equal((await bob.call('DELETE', `/api/claims/${claim.id}`)).status, 403);
  assert.equal((await ann.call('DELETE', `/api/claims/${claim.id}`)).status, 200);
  assert.deepEqual(await guest.claims(), []);
  assert.equal((await guest.draw(inside[0])).status, 201);
}));

test('the people of a space erase everything in it, however old, and nothing outside', () => site(async ({ app, visitor }) => {
  const [ann, bob, guest] = [await visitor('ann'), await visitor('bob'), await visitor(null)];
  const { claim } = await ann.claim(at('cube', 6000, 0, 256));
  await ann.call('POST', `/api/claims/${claim.id}/guests`, { username: 'bob' });
  const face = 'cube-3';
  const byBob = (await bob.draw(line([[5900, 0], [6100, 20]], { face }))).stroke.id;
  const flying = (await bob.draw(mark3d('cube', 6000, 40))).stroke;
  assert.deepEqual(flying.view.a, [6000, 0], '3D marks of a space show in the space on every face');
  const outside = (await bob.draw(line([[6400, 0], [6500, 20]], { face }))).stroke.id;
  const byAnn = (await ann.draw(line([[5900, 50], [6100, 70]], { face }))).stroke.id;
  app.dbCtx.db.prepare('UPDATE strokes SET created_at = created_at - 999999999').run();
  assert.equal((await guest.erase(byBob)).status, 403);
  assert.equal((await ann.erase(outside)).status, 403);
  const me = await ann.erase(byBob);
  assert.equal(me.status, 200);
  assert.equal((await ann.erase(flying.id)).status, 200);
  assert.equal((await bob.erase(byAnn)).status, 200, 'guests may do that, too');
}));

test('the owner and moderators claim a space too, without a second account', () => site(async ({ app, visitor }) => {
  const spot = { solid: 'cube', x: 40000, y: 0, r: CLAIM_SIZES[0] };
  const inside = line([[39990, 0], [40010, 5]], { face: 'cube-front' });
  const boss = await visitor(null);
  assert.equal((await boss.claim(spot)).status, 401);
  const signedIn = await boss.call('POST', '/api/auth/login', { username: 'master', password: 'pw' });
  assert.equal(signedIn.status, 200);
  assert.equal((await boss.check(spot)).status, 200);
  const mine = await boss.claim(spot);
  assert.equal(mine.status, 201);
  assert.equal(mine.claim.role, 'owner');
  assert.equal(mine.claim.owner, 'Infinite Canvas'); // never the name they sign in with
  assert.equal((await boss.claims())[0].role, 'owner');
  assert.equal((await boss.claim({ ...spot, x: 50000 })).status, 409); // one each, like everybody
  assert.equal((await boss.draw(inside)).status, 201);
  assert.equal((await boss.call('PATCH', `/api/claims/${mine.claim.id}`, { bg: { type: 'color', colors: ['#ffeeaa'] } })).status, 200);
  assert.equal((await boss.call('GET', '/api/me')).user, null);
  const other = await visitor('someone');
  assert.equal((await other.draw(inside)).status, 403);
  assert.equal((await other.claims())[0].role, undefined);
  assert.equal(app.dbCtx.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
  for (const username of ['~owner', 'owner']) assert.equal((await other.call('POST', '/api/auth/login', { username, password: 'none' })).status, 401);
}));

test('nobody claims a place with drawings of others; the check says what is in the way', () => site(async ({ visitor }) => {
  const [ann, bob] = [await visitor('ann'), await visitor('bob')];
  const place = at('cube', 6000, 0, 256);
  assert.equal((await ann.draw(line([[5900, 0], [6100, 20]], { face: 'cube-front' }))).status, 201);
  assert.equal((await ann.check(place)).ok, true, 'own drawings are fine');
  await bob.draw(line([[6200, 0], [6300, 20]], { face: 'cube-4' }));
  await bob.draw(mark3d('cube', 6100, 0));
  const seen = await ann.check(place);
  assert.deepEqual([seen.ok, seen.reason, seen.faces, seen.space, seen.marks.length], [false, 'drawings', [4], true, 2]);
  assert.ok(seen.marks[0].box[0] < 6200 && seen.marks[0].box[2] > 6300);
  assert.equal((await ann.claim(place)).status, 409);
  const { place: free } = await ann.check(place, 'free');
  assert.ok(Math.hypot(free.x - place.x, free.y) < 800, JSON.stringify(free));
  assert.equal((await ann.check(free)).ok, true);
  assert.equal((await ann.claim(free)).status, 201);
  // From the middle, where nothing can be claimed, the search leads out
  const { place: away } = await bob.check(at('icosahedron', 0, 0, 64), 'free');
  assert.ok(!reachesCenter(away));
  assert.equal((await bob.check(at('cube', 0, 0, 64))).reason, 'center');
}));

test('a claimed space stays in the file of a canvas, without its owner', () => site(async ({ app, canvas, visitor }) => {
  const { exportCanvas, createCanvasImporter } = await import('../src/canvas-file.js');
  const { gzipSync } = await import('node:zlib');
  const { claimsFor } = await import('../src/claims.js');
  const ann = await visitor('ann');
  const bg = { type: 'linear', colors: ['#112233', '#445566'], angle: 45 };
  await ann.claim(at('cube', 6000, 0, 256), bg);
  const { stroke } = await ann.draw(mark3d('cube', 6000, 0));
  let text = '';
  for await (const part of exportCanvas(app.dbCtx, app.dbCtx.stmts.getCanvasById.get(canvas.id))) text += part;
  assert.doesNotMatch(text, /ann/);
  const { rootId } = await createCanvasImporter(app.dbCtx, app.config.limits).run([gzipSync(text)]);
  const [copy] = claimsFor(app.dbCtx).list(rootId);
  assert.deepEqual([copy.solid, copy.x, copy.y, copy.r, copy.bg, copy.owner], ['cube', 6000, 0, 256, bg, null]);
  const row = app.dbCtx.db.prepare('SELECT ax, ay FROM strokes_space ORDER BY id DESC').get();
  assert.deepEqual([row.ax, row.ay], stroke.view.a);
}));

test('a 3D mark is seen at its X, Y on every face', () => {
  for (const solid of ['tetrahedron', 'cube', 'icosahedron']) {
    const raw = { ...mark3d(solid, 40000, 7000), id: 1 };
    raw.view = { ...raw.view, a: [40000, 7000] };
    for (const f of getShape(solid).faces) {
      const [p] = castMark(raw, f, solid)._pts;
      assert.ok(Math.hypot(p.x - 40000, p.y - 7000) < 30, `${solid} ${f.index}: ${p.x}, ${p.y}`);
    }
  }
  assert.equal(CLAIM_SIZES.includes(claimBox(at('cube', 0, 0, 64)).maxx), true);
});
