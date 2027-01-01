// Limits on reports that a well-meaning visitor never meets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { parseConfig } from '../src/config.js';
import { createReportTrust } from '../src/report-trust.js';

const DAY = 24 * 3600_000;
const { limits } = parseConfig({});
function setup() {
  const db = openDb(':memory:');
  const clock = { now: 1e12 };
  const trust = createReportTrust(db, limits);
  const who = (person, net = `net-${person}`) => ({ person, net });
  return {
    clock, trust, who,
    weigh: (w, n = 1) => Array.from({ length: n }, () => trust.weigh(w, clock.now)),
    answer: (w, right, n = 1) => { for (let i = 0; i < n; i++) { clock.now += 60_000; trust.learn([w], right, clock.now); } },
    close: () => db.close(),
  };
}

test('new, mostly right and sometimes wrong visitors are always heard', () => {
  const s = setup();
  const ann = s.who('ann'), bob = s.who('bob');
  assert.deepEqual(new Set(s.weigh(ann, 50)), new Set(['tell']));
  s.answer(ann, false, 4);
  assert.deepEqual(new Set(s.weigh(ann, 50)), new Set(['tell']), 'four mistakes are forgiven');
  s.answer(bob, true, 3);
  s.answer(bob, false, 11);
  assert.deepEqual(new Set(s.weigh(bob, 50)), new Set(['tell']), 'one right report makes up for several mistakes');
  s.close();
});

test('who is always wrong gets two a day through, and comes back by being right or by waiting', () => {
  const s = setup();
  const eve = s.who('eve');
  s.answer(eve, false, 5);
  assert.deepEqual(s.weigh(eve, 4), ['list', 'list', 'drop', 'drop']);
  s.clock.now += DAY;
  assert.deepEqual(s.weigh(eve, 3), ['list', 'list', 'drop']);
  s.answer(eve, true, 2);
  assert.deepEqual(s.weigh(eve), ['tell']);
  const mia = s.who('mia');
  s.answer(mia, false, 8);
  s.clock.now += 31 * DAY;
  assert.deepEqual(s.weigh(mia), ['tell']);
  s.close();
});

test('throwing the cookie away helps only until the network is known, and neighbors are not hurt early', () => {
  const s = setup();
  for (let i = 0; i < 14; i++) s.answer(s.who(`fresh-${i}`, 'home'), false);
  assert.deepEqual(s.weigh(s.who('neighbor', 'home')), ['tell']);
  s.answer(s.who('fresh-14', 'home'), false);
  const got = Array.from({ length: 9 }, (_, i) => s.weigh(s.who(`later-${i}`, 'home'))[0]);
  assert.deepEqual(got, [...Array(6).fill('list'), 'drop', 'drop', 'drop']);
  assert.deepEqual(s.weigh(s.who('elsewhere')), ['tell']);
  s.close();
});

test('a burst by one visitor sets off three notifications an hour', () => {
  const s = setup();
  const ann = s.who('ann');
  const burst = () => Array.from({ length: 10 }, () => s.trust.mayAlarm(ann, s.clock.now)).filter(Boolean).length;
  assert.equal(burst(), 3);
  s.clock.now += 3600_000;
  assert.equal(burst(), 3);
  s.close();
});
