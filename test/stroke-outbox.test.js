// Fast scribbling, short outages, and a quick Undo must never lose or mix up marks.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrokeOutbox } from '../public/js/stroke-outbox.js';

const ok = (id) => ({ ok: true, status: 201, data: { stroke: { id } } });
const tooFast = { ok: false, status: 429, data: { reason: 'rate', retryAfter: 1 } };

function setup(script) {
  const sent = [];
  const removed = [];
  const waits = [];
  let clock = 1_000_000;
  const box = createStrokeOutbox({
    now: () => clock,
    wait: async (ms) => { waits.push(ms); clock += ms; },
    remove: async (id) => { removed.push(id); return { ok: true, status: 200, data: { id } }; },
    post: async (rootId, body) => {
      sent.push(body);
      const step = script(sent.length, body);
      if (step instanceof Error) throw step;
      return step;
    },
  });
  return { box, sent, removed, waits };
}

test('strokes are sent in the order they were drawn, and a too-fast answer is retried', async () => {
  const t = setup((n) => (n === 2 ? tooFast : ok(n)));
  const entries = ['a', 'b', 'c'].map((name) => t.box.submit(1, { name }));
  const results = await Promise.all(entries.map((e) => e.done));
  assert.deepEqual(results.map((r) => r.status), ['saved', 'saved', 'saved']);
  assert.deepEqual(t.sent.map((b) => b.name), ['a', 'b', 'b', 'c']);
  assert.deepEqual(t.waits, [1000]);
  assert.equal(t.sent[1].key, t.sent[2].key, 'a retry carries the same key, so the server can spot a repeat');
  assert.notEqual(t.sent[0].key, t.sent[1].key);
});

test('a short network outage is waited out; other refusals are reported at once', async () => {
  const t = setup((n, body) => {
    if (body.name === 'full') return { ok: false, status: 409, data: { reason: 'full' } };
    return n < 4 ? new Error('offline') : ok(n);
  });
  const first = await t.box.submit(1, { name: 'x', startedAt: 1_000_000 }).done;
  assert.equal(first.status, 'saved');
  assert.deepEqual(t.waits, [400, 800, 1600]);
  const second = await t.box.submit(1, { name: 'full' }).done;
  assert.equal(second.status, 'refused');
  assert.equal(second.res.status, 409);
});

test('an outage that never ends gives up and drops an outdated start time on the way', async () => {
  const t = setup(() => new Error('offline'));
  const out = await t.box.submit(1, { startedAt: 1_000_000 }).done;
  assert.equal(out.status, 'refused');
  assert.equal(t.sent[0].startedAt, 1_000_000);
  assert.equal(t.sent.at(-1).startedAt, undefined);
});

test('a visitor whose clock is slow can still draw', async () => {
  const t = setup((n, body) => (body.startedAt != null
    ? { ok: false, status: 400, data: { reason: 'clock', error: 'Stroke duration exceeded' } } : ok(n)));
  const first = await t.box.submit(1, { name: 'a', startedAt: 1_000_000 }).done;
  const second = await t.box.submit(1, { name: 'b', startedAt: 1_000_000 }).done;
  assert.deepEqual([first.status, second.status], ['saved', 'saved']);
  assert.deepEqual(t.sent.map((b) => b.name), ['a', 'a', 'b'], 'learned once, not asked again');
  assert.deepEqual(t.waits, []);
});

test('Undo right after drawing takes back that stroke, whether or not it was sent already', async () => {
  const t = setup((n) => ok(n));
  const a = t.box.submit(1, { name: 'a' });
  const b = t.box.submit(1, { name: 'b' });
  t.box.cancel(a); // already on its way
  t.box.cancel(b); // still waiting
  assert.equal((await a.done).status, 'cancelled');
  assert.equal((await b.done).status, 'cancelled');
  assert.deepEqual(t.sent.map((x) => x.name), ['a']);
  assert.deepEqual(t.removed, [1]);
});
