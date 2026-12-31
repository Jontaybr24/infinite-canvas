// Claimed spaces with much in them and around them: limits, speed, wide brushes, and marks from older versions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClaims } from '../public/js/claims.js';
import { createFaceCast } from '../public/js/face-cast.js';
import { claimPoly, claimsAround, claimsOverlap, middleAt, touchesBody } from '../public/shared/claims.js';
import { validateAndDecodeStroke } from '../public/shared/codec.js';
import { SOLIDS } from '../public/shared/solids.js';
import { getShape } from '../public/shared/space-layout.js';
import { claimsFor } from '../src/claims.js';
import { anchorOldMarks, readSpacePart } from '../src/space-strokes.js';
import { saveStroke } from '../src/strokes.js';
import { line, mark3d, site } from './helpers/claim-site.js';

const at = (solid, x, y, r) => ({ solid, x, y, r });
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('old 3D marks of one drawing get one place together, like new ones, and quickly', () => site(async ({ app, visitor }) => {
  const { dbCtx } = app;
  const guest = await visitor(null);
  for (const dx of [0, 60, 120, 180]) await guest.draw(mark3d('cube', 9000 + dx, 0));
  const places = () => dbCtx.db.prepare('SELECT ax, ay FROM strokes_space ORDER BY id').all().map((r) => `${r.ax},${r.ay}`);
  const drawn = places();
  assert.equal(new Set(drawn).size, 1);
  const again = () => { dbCtx.db.exec("UPDATE strokes_space SET ax = 0, ay = 0; DELETE FROM app_meta WHERE key = 'space_anchors'"); anchorOldMarks(dbCtx); };
  again();
  assert.deepEqual(places(), drawn);

  const sheet = dbCtx.db.prepare("SELECT id FROM canvases WHERE face = 'cube-space'").get().id;
  dbCtx.stmts.addPeople.run('old', 'old', 'old');
  dbCtx.tx(() => {
    for (let i = 0; i < 3000; i++) {
      const raw = mark3d('cube', 9000 + (i * 37) % 400, (i * 91) % 400);
      const parsed = validateAndDecodeStroke(raw, app.config.limits);
      const space = { ...readSpacePart(raw.view, parsed, app.config.limits), anchor: [0, 0] };
      saveStroke(dbCtx, sheet, { sessionId: 'old', ipKey: 'old', painterKey: 'old' }, parsed, { space, dive: null, at: 1 });
    }
  });
  const began = performance.now();
  again();
  assert.ok(performance.now() - began < 2500, `${performance.now() - began} ms`);
  assert.equal(new Set(places()).size, 1);
}));

test('the paint of a wide 3D brush stays out of a space as it does on a face', () => site(async ({ visitor }) => {
  const [ann, bob] = [await visitor('ann'), await visitor('bob')];
  await ann.claim(at('cube', 6000, 0, 256));
  for (const [brush, status] of [['pen', 201], ['spray', 403], ['splatter', 403]]) {
    assert.equal((await bob.draw({ ...mark3d('cube', 6256 + 80, 0), brush, width: 60 })).status, status, brush);
    assert.equal((await bob.draw(line([[6336, 0], [6356, 10]], { face: 'cube-2', brush, width: 60 }))).status, status, brush);
  }
}));

test('nobody changes spaces many times a second, and everybody is told what changed', () => site(async ({ app, canvas, visitor }) => {
  const ann = await visitor('ann');
  const news = [];
  const { emit } = app.events ?? {};
  if (emit) app.events.emit = (root, type, data) => { if (type === 'claims') news.push(data); return emit.call(app.events, root, type, data); };
  const { claim } = await ann.claim(at('cube', 6000, 0, 256));
  const answers = await Promise.all(Array.from({ length: 60 }, () => ann.call('PATCH', `/api/claims/${claim.id}`, { bg: null })));
  assert.ok(answers.filter((a) => a.status === 429).length >= 40);
  assert.equal((await ann.call('POST', `/api/claims/${claim.id}/guests`, { username: 'x' })).status, 429);
  if (emit) {
    assert.deepEqual([news[0].claim.owner, news[0].people], ['The ann', true]);
    assert.ok(!JSON.stringify(news).match(/role|guests|userId|ipKey/));
  }
  assert.equal(claimsFor(app.dbCtx).list(canvas.id).length, 1);
}));

test('a free place is found beyond hundreds of spaces, without long pauses', () => site(async ({ app, canvas, visitor }) => {
  const ann = await visitor('ann');
  const claims = claimsFor(app.dbCtx);
  for (let i = 0; i < 300; i++) {
    const { place } = await ann.check(at('icosahedron', 0, 0, 128), 'free').then((r) => (r.place ? r : null)) ?? { place: await claims.findFree(canvas.id, at('icosahedron', 0, 0, 128), {}) };
    assert.ok(place, `after ${i}`);
    claims.addImported(canvas.id, place, null, 1);
  }
  const list = claims.list(canvas.id);
  assert.equal(list.length, 300);
  assert.ok(!list.some((a, i) => list.some((b, k) => k > i && claimsOverlap(a, b))));
}));

test('quick answers about spaces are the exact ones', () => {
  let seed = 3;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const solid of [...SOLIDS, 'flat']) {
    const all = Array.from({ length: 60 }, () => at(solid, Math.round(random() * 3000), Math.round(random() * 3000), [64, 128, 256][Math.floor(random() * 3)]));
    for (let i = 0; i < 40; i++) {
      const mid = middleAt(solid, random() * 3000, random() * 3000);
      const xyz = Array.from({ length: 30 }, (_, k) => mid[k % 3] + (random() - 0.5) * 400);
      assert.deepEqual(claimsAround(all, xyz, 5), all.filter((c) => touchesBody(xyz, 5, c)), solid);
    }
    // Nothing inside both of two spaces that are said to be apart
    for (const a of all.slice(0, 20)) {
      for (const b of all) {
        if (claimsOverlap(a, b)) continue;
        for (const f of getShape(solid).faces) {
          const corners = claimPoly(a, f.index);
          for (const [x, y] of corners) {
            const near = [a.x + (x - a.x) * 0.999, a.y + (y - a.y) * 0.999];
            assert.ok(!claimPoly(b, f.index).every(([px, py], i, p) => { const [qx, qy] = p[(i + 1) % p.length]; return (qx - px) * (near[1] - py) - (qy - py) * (near[0] - px) > 1e-6; }));
          }
        }
      }
    }
  }
});

test('claiming over marks without a name of your own warns that people may guess', () => site(async ({ visitor }) => {
  const ann = await visitor('ann');
  await ann.draw(line([[6000, 0], [6100, 20]], { face: 'cube-2', sign: false }));
  assert.equal((await ann.check(at('cube', 9000, 0, 128))).unsigned, false);
  const seen = await ann.check(at('cube', 6000, 0, 256));
  assert.deepEqual([seen.ok, seen.unsigned], [true, true]);
}));

test('a mark that gets another place moves on the face, also while an old answer is on its way', async () => {
  for (const slow of [false, true]) {
    let anchor = [6100, 0];
    let own = [];
    let calls = 0;
    const load = async () => {
      const mark = { ...mark3d('cube', 6100, 0), id: 1, t: 1 };
      mark.view = { ...mark.view, a: anchor };
      if (slow && ++calls === 1) await wait(60);
      return { ok: true, data: { all: true, strokes: [mark] } };
    };
    const shown = new Map();
    const tiles = {
      applyRemove: (ids) => ids.forEach((id) => shown.delete(id)), applyFlags() {}, noteOtherSheet() {},
      addStrokes: (list) => list.forEach((s) => shown.set(s.id, s)), applyStroke: (s) => shown.set(s.id, s),
    };
    const solidState = { rootId: 1, solid: 'cube', faceIndex: 2, spaceSheetId: () => 9, activeSheetId: () => 5 };
    const cast = createFaceCast({ solidState, dives: { want() {}, lines: () => [] }, tiles, onChange() {}, claims: { on: () => own }, load });
    const look = () => cast.look({ x: 6000, y: 0, zoom: 1 }, 1000, 800);
    look();
    await wait(20);
    look();
    anchor = [6000, 0];
    own = [{ id: 1, ...at('cube', 6000, 0, 256) }];
    cast.claimsChanged();
    for (let i = 0; i < 5; i++) { look(); await wait(25); }
    assert.deepEqual([...shown.values()].map((s) => Math.round(s._pts[0].x)), [5999], `slow ${slow}`);
  }
});

test('news about spaces are taken over without asking for the whole list again', async () => {
  let asked = 0;
  const first = { id: 1, ...at('cube', 6000, 0, 256), bg: null, owner: 'Ann', role: 'owner', guests: [] };
  const claims = createClaims({ solidState: { solid: 'cube', faceIndex: 0 }, fetchClaims: async () => { asked++; return { ok: true, data: { claims: [first] } }; } });
  await claims.load(7);
  claims.onNews({ claim: { id: 1, ...at('cube', 6000, 0, 256), bg: { type: 'color', colors: ['#ff0000'] }, owner: 'Ann' }, people: false }, true);
  claims.onNews({ claim: { id: 2, ...at('cube', 9000, 0, 256), bg: null, owner: 'Bob' }, people: true }, false);
  assert.deepEqual(claims.list.map((c) => [c.id, c.role, c.bg?.colors[0]]).sort(), [[1, 'owner', '#ff0000'], [2, undefined, undefined]]);
  claims.onNews({ gone: 2 }, false);
  assert.equal(claims.list.length, 1);
  assert.equal(asked, 1);
});
