import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnswers } from '../src/answers.js';

const read = async (p) => JSON.parse((await p).raw.toString());

test('a finished answer is reused, and never after something was removed', async () => {
  const a = createAnswers();
  let n = 0;
  const build = async () => ({ n: ++n });
  assert.deepEqual(await read(a.get('k', 's1', 5, build)), { n: 1 });
  assert.deepEqual(await read(a.get('k', 's1', 5, build)), { n: 1 });
  assert.deepEqual(await read(a.get('k', 's2', 4, build)), { n: 2 });
});

test('new strokes: a quick answer is fresh, a slow one comes later and the last one goes out now', async () => {
  const quick = createAnswers(8, 60_000);
  await quick.get('k', 's', 1, async () => ({ n: 1 }));
  assert.deepEqual(await read(quick.get('k', 's', 2, async () => ({ n: 2 }))), { n: 2 });

  const a = createAnswers(8, 5);
  await a.get('k', 's', 1, async () => ({ n: 1 }));
  let builds = 0, finish;
  const slow = () => { builds++; return new Promise((resolve) => { finish = () => resolve({ n: 3 }); }); };
  assert.deepEqual(await read(a.get('k', 's', 3, slow)), { n: 1 });
  assert.deepEqual(await read(a.get('k', 's', 3, slow)), { n: 1 });
  finish();
  while ((await read(a.get('k', 's', 3, slow))).n !== 3) await new Promise((r) => { setTimeout(r, 5); });
  assert.equal(builds, 1);
});

test('a failed answer is not kept', async () => {
  const a = createAnswers();
  await assert.rejects(a.get('k', 's', 1, async () => { throw new Error('no'); }));
  assert.deepEqual(await read(a.get('k', 's', 1, async () => ({ ok: true }))), { ok: true });
});
