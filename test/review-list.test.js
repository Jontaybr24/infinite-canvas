import test from 'node:test';
import assert from 'node:assert/strict';
import { buttonsFor, createReviewStore, describeItem, fitView, itemKey, planCards, signature } from '../admin/review-list.js';
import { markAt } from '../public/js/report-mode.js';

const bbox = { minx: 0, miny: 0, maxx: 10, maxy: 10 };
const flag = (id, extra = {}) => ({ canvasId: 1, category: 'nsfw', reason: 'shape', score: 0.9, strokeIds: [id], strokeCount: 1, bbox, ...extra });
const review = (reviewId) => ({ ...flag(100 + reviewId), reviewId });
const report = (reportId, extra = {}) => ({ ...flag(200 + reportId), reportId, people: 1, reasons: [{ reason: 'gore', count: 1 }], notes: [], hidden: 'none', ...extra });

// A server whose answers wait until the test lets them go
function fakeServer(lists) {
  const calls = [];
  const api = (path, method = 'GET', body) => new Promise((resolve) => {
    const kind = method === 'POST' ? 'act' : path.split('/').pop();
    calls.push({ kind, path, body, resolve });
  });
  const answer = (c, over) => c.resolve(over || { ok: true, status: 200, data: c.kind === 'flagged' ? { items: [...lists.flagged] } : { [c.kind]: [...lists[c.kind]] } });
  const tick = () => new Promise((r) => { setImmediate(r); });
  return {
    api,
    calls,
    async flush(over) { for (const c of calls.splice(0)) answer(c, over); await tick(); },
    answer: async (c, over) => { answer(c, over); await tick(); },
  };
}

test('an answered card leaves the list at once and nothing else is touched or loaded from scratch', async () => {
  const lists = { flagged: [flag(1), flag(2), flag(3)], reviews: [review(1)], reports: [report(1), report(2)] };
  const srv = fakeServer(lists);
  const store = createReviewStore({ api: srv.api });
  const seen = [];
  store.onChange(() => seen.push([store.status, store.items('all').map((it) => it.strokeIds[0])]));
  store.setCanvas(1);
  assert.equal(store.status, 'loading');
  await srv.flush();
  assert.deepEqual(seen.at(-1), ['ready', [1, 2, 3]]);

  // A poll is on its way while the moderator answers
  store.refresh({ flagged: false });
  const oldPoll = srv.calls.splice(0);
  seen.length = 0;
  const shown = new Map(store.items('all').map((it) => [itemKey(it), signature(it)]));
  const acting = store.act('safe', store.items('all')[1]);
  const [call] = srv.calls.splice(0);
  assert.deepEqual([call.path, call.body], ['/strokes/mark-safe', { canvasId: 1, ids: [2] }]);
  await srv.answer(call, { ok: true, status: 200, data: {} });
  assert.deepEqual(await acting, { ok: true });
  assert.deepEqual(seen, [['ready', [1, 3]]], 'one change, no empty list in between');
  assert.deepEqual(planCards(shown, store.items('all')), { drop: ['flag:2'], add: [] }, 'the other cards stay as they are');

  // The old poll and a failed answer bring nothing back and empty nothing
  for (const c of oldPoll) await srv.answer(c);
  await srv.flush({ ok: false, status: 502, data: null });
  assert.deepEqual(store.items('all').map((it) => it.strokeIds[0]), [1, 3]);
  assert.equal(store.items('reports').length, 2);
  assert.equal(store.status, 'ready');

  // Choosing the same canvas again is a quiet refresh too; another canvas starts anew
  store.setCanvas(1);
  assert.equal(store.items('all').length, 2);
  lists.flagged = [flag(1), flag(3), flag(9)];
  await srv.flush();
  assert.deepEqual(planCards(shown, store.items('all')).add.map(itemKey), ['flag:9']);
  store.setCanvas(2);
  assert.deepEqual([store.status, store.items('all').length], ['loading', 0]);
});

test('a refresh of the requests does not swallow a refresh of the hidden drawings that was still running', async () => {
  const lists = { flagged: [flag(1)], reviews: [], reports: [] };
  const srv = fakeServer(lists);
  const store = createReviewStore({ api: srv.api });
  store.setCanvas(1);
  await srv.flush();
  lists.flagged = [];
  store.refresh();
  store.refresh({ flagged: false });
  await srv.flush();
  assert.equal(store.items('all').length, 0);
});

test('answers of other moderators, grown reports and a lost connection', async () => {
  const srv = fakeServer({ flagged: [], reviews: [review(1), review(2)], reports: [report(1), report(2)] });
  const store = createReviewStore({ api: srv.api });
  store.setCanvas(1);
  await srv.flush();
  const answerAct = async (name, item, over) => {
    const p = store.act(name, item);
    await srv.answer(srv.calls.pop(), over);
    return p;
  };
  assert.deepEqual(await answerAct('approve', store.items('reviews')[0], { ok: false, status: 409, data: { error: 'Someone already answered this one.' } }),
    { ok: false, gone: true, error: 'Someone already answered this one.' });
  assert.deepEqual(store.items('reviews').map((it) => it.reviewId), [2]);
  assert.equal((await answerAct('hide', store.items('reports')[0], { ok: false, status: 409, data: { error: 'New marks', reason: 'grown' } })).gone, false);
  assert.equal((await answerAct('dismiss', store.items('reports')[0], { ok: false, status: 500, data: null })).gone, false);
  const out = await answerAct('hide', store.items('reports')[0], { ok: false, status: 404, data: { error: 'Not found' } });
  assert.deepEqual([out.gone, /signed out/.test(out.error)], [false, true], 'a moderator who was signed out has answered nothing');
  assert.equal(store.items('reports').length, 2);
  await answerAct('safe', store.items('reports')[0], { ok: true, status: 200, data: {} });
  assert.equal(store.items('reports').length, 2, 'the report itself still wants an answer');
  await answerAct('hide', store.items('reports')[0], { ok: true, status: 200, data: {} });
  assert.deepEqual(store.items('reports').map((it) => it.reportId), [2]);
  assert.equal(store.find('report:2').reportId, 2);
  assert.equal(store.find('report:1'), null);
});

test('the inspect bar offers what fits the state of a drawing and the role of the moderator', () => {
  const acts = (entry, canDelete = false) => buttonsFor({ done: false, deleted: false, ...entry }, canDelete).map((b) => b.act);
  assert.deepEqual(acts({ item: review(1), hidden: 'all' }), ['approve', 'deny']);
  assert.deepEqual(acts({ item: review(1), hidden: 'none', done: true }), ['nsfw']);
  assert.deepEqual(acts({ item: report(1), hidden: 'none' }), ['hide', 'dismiss']);
  assert.deepEqual(acts({ item: report(1), hidden: 'all' }, true), ['hide', 'dismiss', 'safe', 'delete']);
  assert.deepEqual(acts({ item: report(1), hidden: 'none', done: true }), ['nsfw']);
  assert.deepEqual(acts({ item: flag(1), hidden: 'all' }, true), ['safe', 'delete']);
  assert.deepEqual(acts({ item: flag(1), hidden: 'none', done: true }), ['nsfw']);
  assert.deepEqual(acts({ item: flag(1), hidden: 'all', deleted: true }, true), []);
  assert.equal(describeItem(report(1, { people: 3, reasons: [{ reason: 'hate', count: 2 }, { reason: 'other', count: 1 }] })), 'Reported by 3 people: Hate (2), Something Else (1)');
  assert.equal(describeItem(report(1)), 'Reported by 1 person: Gore');
});

test('an inspected drawing sits in the middle of the free part of the screen', () => {
  const [vw, vh] = [390, 844];
  const free = { left: 0, right: 390, top: 260, bottom: 700 };
  const b = { minx: 1000, maxx: 1200, miny: -500, maxy: -450 };
  const cam = fitView(b, free, vw, vh);
  const zoom = 2 ** cam.z;
  const at = (x, y) => [(x - cam.x) * zoom + vw / 2, (y - cam.y) * zoom + vh / 2];
  const [x0, y0] = at(b.minx, b.miny);
  const [x1, y1] = at(b.maxx, b.maxy);
  assert.ok(Math.abs((x0 + x1) / 2 - 195) < 1e-6 && Math.abs((y0 + y1) / 2 - 480) < 1e-6);
  assert.ok(x0 > 0 && x1 < 390 && x1 - x0 > 200);
});

test('a tap in report mode means the fine mark over a large one, then the newest', () => {
  const s = (id, width, pts) => ({
    id, width, _pts: pts,
    _bbox: { minx: Math.min(...pts.map((p) => p.x)) - width / 2, maxx: Math.max(...pts.map((p) => p.x)) + width / 2, miny: Math.min(...pts.map((p) => p.y)) - width / 2, maxy: Math.max(...pts.map((p) => p.y)) + width / 2 },
  });
  const across = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  const strokes = [s(1, 4, across), s(2, 4, across), s(3, 120, across), s(4, 4, [{ x: 0, y: 30 }, { x: 100, y: 30 }])];
  assert.equal(markAt(strokes, 50, 0, 1, false).id, 2);
  assert.equal(markAt(strokes, 50, 30, 1, false).id, 4);
  assert.equal(markAt(strokes, 50, -40, 1, false).id, 3);
  assert.equal(markAt(strokes, 50, 300, 1, true), null);
});
