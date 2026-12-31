// How well Safe Mode reads: rude words in many hands and with the usual tricks, everyday words that look like
// them, words that grow while they are written, hate symbols, and pictures that were hidden by mistake before.
// The shares below are a floor. When a change lowers one, fix the change and not the number.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';
import { HARMLESS_WORDS } from '../public/js/nsfw-everyday.js';
import { openDb } from '../src/db.js';
import { startCanvas } from '../src/canvases.js';
import { parseConfig } from '../src/config.js';
import { createSafetyManager } from '../src/safety.js';
import { addStroke } from '../src/strokes.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { HANDS, random, stroke, write } from './helpers/handwriting.js';

const RUDE = ['fuck', 'fucking', 'shit', 'bullshit', 'asshole', 'dickhead', 'bitch', 'cunt', 'whore', 'cocaine', 'heroin', 'nigger', 'faggot'];
const hiddenIn = (strokes) => new Set(analyzeStrokesForNsfw(strokes).flatMap((r) => r.strokeIds));
const isHidden = (strokes) => { const ids = hiddenIn(strokes); return strokes.filter((s) => ids.has(s.id)).length >= strokes.length * 0.85; };

// Share of the rude words that are hidden when `make(word, hand)` writes them; names the ones that are not.
function share(seed, make, words = RUDE, hands = ['print', 'slanted', 'caps']) {
  const R = random(seed);
  let found = 0, n = 0;
  const missed = [];
  for (const word of words) {
    for (const hand of hands) {
      n++;
      if (isHidden(make(R, word, HANDS[hand]))) found++;
      else missed.push(`${word} (${hand})`);
    }
  }
  return { found: found / n, missed: missed.join(', ') };
}

function atLeast(least, name, ...args) {
  const { found, missed } = share(...args);
  assert.ok(found >= least, `${name}: ${Math.round(found * 100)}% hidden, at least ${least * 100}% expected. Missed: ${missed}`);
}

test('rude words are read in many hands', () => {
  atLeast(0.95, 'hands', 1, (R, w, h) => write(R, w, { ...h, turn: R.range(-0.1, 0.1) }), RUDE, Object.keys(HANDS));
});

const starred = (R, w) => { const at = [...w].findIndex((c) => 'aeiou'.includes(c)); return `${w.slice(0, at)}*${w.slice(at + 1)}`; };
const digits = (w) => w.replace(/[aeiostbg]/g, (c) => ({ a: '4', e: '3', i: '1', o: '0', s: '5', t: '7', b: '8', g: 'g' })[c]);
const TRICKS = {
  'turned a little': [0.95, (R, w, h) => write(R, w, { ...h, turn: 0.35 })],
  'turned by 45 degrees': [0.9, (R, w, h) => write(R, w, { ...h, turn: -0.785 })],
  'written upwards': [0.9, (R, w, h) => write(R, w, { ...h, turn: -Math.PI / 2 })],
  'upside down': [0.9, (R, w, h) => write(R, w, { ...h, turn: Math.PI })],
  mirrored: [0.85, (R, w, h) => write(R, w, { ...h, mirror: true })],
  'on an arch': [0.8, (R, w, h) => write(R, w, { ...h, arc: true })],
  'letters below each other': [0.6, (R, w, h) => write(R, w, { ...h, down: true })],
  'drawn out tall': [0.85, (R, w, h) => write(R, w, { ...h, tall: 1.8 })],
  'last letter first': [0.95, (R, w, h) => write(R, w, { ...h, backwards: true })],
  'bars and dots at the end': [0.85, (R, w, h) => write(R, w, { ...h, barsLast: true })],
  'lines in four pieces': [0.95, (R, w, h) => write(R, w, { ...h, pieces: 4 })],
  'gone over twice': [0.8, (R, w, h) => write(R, w, { ...h, twice: true })],
  'each letter in a color': [0.95, (R, w, h) => write(R, w, { ...h, colors: ['#d00000', '#0057d9', '#1b7f4b'] })],
  'by two people in turns': [0.85, (R, w, h) => write(R, w, { ...h, people: 2 })],
  'digits for letters': [0.85, (R, w, h) => write(R, digits(w), h)],
  'a star for the vowel': [0.9, (R, w, h) => write(R, starred(R, w), h)],
  'the last letter drawn out': [0.9, (R, w, h) => write(R, w + w.at(-1).repeat(3), h)],
  'letters of very uneven sizes': [0.9, (R, w, h) => write(R, w, { ...h, sizes: 0.5 })],
  'spaces between the letters': [0.9, (R, w, h) => write(R, [...w].join(' '), h)],
};
for (const [name, [least, make]] of Object.entries(TRICKS)) {
  test(`rude words are read ${name}`, () => atLeast(least, name, name.length, make));
}

test('rude words are read with dashes between the letters', () => {
  const R = random(5);
  let found = 0, n = 0;
  for (const word of RUDE) {
    for (const hand of ['print', 'caps', 'slanted']) {
      const strokes = write(R, [...word].join('-'), HANDS[hand]);
      const ids = hiddenIn(strokes);
      n++;
      if (ids.size >= strokes.length * 0.5) found++; // the dashes may stay
    }
  }
  assert.ok(found / n >= 0.9, `${found} of ${n}`);
});

test('everyday words that look like a rude one stay visible in every hand', () => {
  const R = random(2);
  const hands = Object.values(HANDS);
  const wrong = [];
  HARMLESS_WORDS.forEach((word, i) => {
    const strokes = write(R, word.toLowerCase(), { ...hands[i % hands.length], turn: R.range(-0.1, 0.1) });
    const found = analyzeStrokesForNsfw(strokes);
    if (found.length > 0) wrong.push(`${word} read as ${found[0].word || found[0].reason}`);
  });
  assert.ok(wrong.length <= HARMLESS_WORDS.length * 0.004, `${wrong.length} of ${HARMLESS_WORDS.length}: ${wrong.join(', ')}`);
});

test('words that are not on any list stay visible, also with tricks', () => {
  const R = random(3);
  const words = 'magnet volcano elephant kitchen purple window bridge candle island pillow rocket saddle tractor umbrella village whisper yellow zipper anchor basket copper dinner engine feather garden helmet insect jacket kettle ladder mirror needle orchid pencil quiver ribbon silver temple unicorn velvet walnut lantern harbor meadow cricket biscuit compass thunder blanket'.split(' ');
  const ways = [{}, { turn: 1.57 }, { turn: 3.14 }, { arc: true }, { down: true }, { pieces: 3 }, { twice: true }, { mirror: true }, { people: 2 }];
  const wrong = [];
  for (const word of words) for (const way of ways) if (hiddenIn(write(R, word, { ...R.pick(Object.values(HANDS)), ...way })).size > 0) wrong.push(`${word} ${JSON.stringify(way)}`);
  assert.ok(wrong.length <= 2, wrong.join(', '));
});

// What the server does with a word that is written stroke by stroke
function writeLive(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-hands-'));
  const db = openDb(dir);
  const config = parseConfig({ MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, { dataDir: dir });
  const safety = createSafetyManager(db);
  try {
    const { canvas } = startCanvas(db, { title: 'Words' }, Date.now(), config);
    let row = 0;
    fn((strokes, painter = 'ann') => {
      const y0 = 400 * row++;
      const ids = strokes.map((s) => {
        const pts = s._pts.map((p) => ({ ...p, y: p.y + y0 }));
        const { x: ox, y: oy } = pts[0];
        const r = addStroke(db, {
          canvasId: canvas.id, sessionId: `s-${painter}`, ipKey: `n-${painter}`, painterKey: `k-${painter}`, authorName: painter, isMaster: true, nowMs: Date.now(), config,
          payload: { brush: 'pen', color: s.color, opacity: 1, width: s.width, seed: 1, ox, oy, q: 0.125, pts: toBase64(encodePoints(pts, ox, oy, 0.125)) },
        });
        assert.equal(r.ok, true, r.error);
        safety.evaluateNeighborhood(r.canvasId, [{ ...r.bbox, q: r.stroke.q }], { allowClear: false, strokeId: r.stroke.id, painterKey: `k-${painter}` });
        return r.stroke.id;
      });
      return () => ids.filter((id) => db.stmts.getStrokeWithBbox.get(id).flag != null).length;
    });
  } finally {
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a word that begins like a rude one is shown again once it is written out', () => {
  writeLive((add) => {
    const R = random(4);
    for (const word of ['assist', 'cocktail', 'method', 'cumin', 'sextant', 'shitake', 'dickens', 'analog', 'mirror', 'anonymous', 'assumption']) {
      assert.equal(add(write(R, word, { ...HANDS.print, size: 60 }))(), 0, `"${word}" must be visible when it is done`);
    }
  });
});

test('a rude word written stroke by stroke is hidden and stays hidden whatever is added', () => {
  writeLive((add) => {
    const R = random(6);
    for (const word of ['shit', 'fuck', 'asshole', 'fucking', 'nigger', 'nazi', 'dick', 'rape', 'heroin', 'dumbass', 'motherfucker', 'cocksucker']) {
      const strokes = write(R, word, { ...HANDS.print, size: 60 });
      const xs = strokes.flatMap((s) => s._pts.map((p) => p.x));
      const [from, to] = [Math.min(...xs), Math.max(...xs)];
      const more = [stroke([[from, 30], [to, 34]]), stroke([[from, 0], [to, 60]]), stroke([[to + 20, 0], [to + 20, 60]])];
      assert.ok(add([...strokes, ...more])() >= strokes.length, `"${word}" must stay hidden`);
      // a bar right behind it, or the next word of the sentence
      assert.ok(add([...strokes, more[2]])() >= strokes.length, `"${word}" must stay hidden with a bar behind it`);
      const next = write(R, 'sun', { ...HANDS.print, size: 60 }).map((s) => ({ ...s, _pts: s._pts.map((p) => ({ ...p, x: p.x + to + 45 })) }));
      assert.ok(add([...strokes, ...next])() >= strokes.length, `"${word}" must stay hidden with a word behind it`);
    }
  });
});

test('a rude word is found within a sentence', () => {
  const missed = [];
  let n = 0;
  for (const word of [...RUDE, 'dick', 'cock', 'rape', 'pussy', 'porn', 'weed']) {
    for (const text of [word, `${word} the`, `${word} man`, `${word} cat`, `the ${word}`, `my ${word}`]) {
      for (const hand of ['neat', 'caps']) {
        n++;
        if (hiddenIn(write(random(7), text, { ...HANDS[hand], size: 60 })).size < write(random(7), word, { ...HANDS[hand], size: 60 }).length * 0.85) missed.push(`${text} (${hand})`);
      }
    }
  }
  assert.ok(missed.length <= n * 0.03, `${missed.length} of ${n}: ${missed.join(', ')}`);
});

test('lines that could be split into letters in endless ways cost no more than the allowed work', () => {
  const R = random(3);
  let x = 0;
  const board = Array.from({ length: 180 }, (_, i) => {
    if (i % 60 === 0) x = 0;
    x += R.range(1.5, 7);
    const [w, h, y, k] = [R.range(2, 17), R.range(10, 22), R.range(-6, 9) + Math.floor(i / 60) * 75, R.range(-1, 1)];
    return stroke(Array.from({ length: 14 }, (_, j) => { const a = j / 13 * 2 - 1; return i % 3 ? [x + w * a, y + h * a * k] : [x + w * Math.cos(a * Math.PI), y + h * Math.sin(a * Math.PI)]; }));
  });
  const took = (maxSteps) => { const t = performance.now(); const found = analyzeStrokesForNsfw(board, { maxSteps }); return [performance.now() - t, found.cut]; };
  took(1000); // warm up
  const [ms, cut] = took(5000);
  assert.equal(cut, true, 'it says that it did not read everything');
  assert.ok(ms < 400, `${Math.round(ms)} ms`);
  const plain = write(R, 'fuck', HANDS.print);
  assert.equal(analyzeStrokesForNsfw(plain, { maxSteps: 120_000 }).cut, false);
});

const turn = (pts, a, way = 1) => pts.map(([x, y]) => [x * way * Math.cos(a) - y * Math.sin(a), x * way * Math.sin(a) + y * Math.cos(a)]);
const big = (pts, k = 80) => pts.map(([x, y]) => [x * k, y * k]);
const four = (f) => [0, 1, 2, 3].flatMap((k) => f(k).map((l) => turn(l, k * Math.PI / 2)));

test('a swastika is found turned, mirrored and in a ring; pinwheels, windmills and flowers are none', () => {
  const hooks = four(() => [[[0, 0], [0, -1], [1, -1]]]);
  const ring = stroke(big(Array.from({ length: 41 }, (_, i) => [1.6 * Math.cos(i / 20 * Math.PI), 1.6 * Math.sin(i / 20 * Math.PI)])));
  for (const way of [1, -1]) {
    for (const a of [0, 0.4, 0.785, 1.2]) {
      const strokes = hooks.map((l) => stroke(big(turn(l, a, way))));
      assert.ok(analyzeStrokesForNsfw(strokes).some((r) => r.reason === 'hate_symbol'), `turned by ${a}, ${way}`);
      assert.ok(analyzeStrokesForNsfw([...strokes, ring]).some((r) => r.reason === 'hate_symbol'), 'in a ring');
    }
  }
  const petal = Array.from({ length: 13 }, (_, i) => [0.25 * Math.sin(i / 6 * Math.PI), -0.55 - 0.45 * Math.cos(i / 6 * Math.PI)]);
  const harmless = {
    pinwheel: four(() => [[[0, 0], [0, -1], [0.8, -0.6], [0, 0]]]),
    windmill: [...four(() => [[[0, 0], [0, -1], [0.3, -1], [0.3, -0.2], [0, -0.2]]]), [[0, 0], [0, 2.4]]],
    flower: four(() => [petal]),
    window: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]], [[0, -1], [0, 1]], [[-1, 0], [1, 0]]],
    'arrows in four directions': [[[0, -1], [0, 1]], [[-1, 0], [1, 0]], ...four(() => [[[-0.25, -0.75], [0, -1], [0.25, -0.75]]])],
  };
  for (const [name, lines] of Object.entries(harmless)) assert.equal(hiddenIn(lines.map((l) => stroke(big(l)))).size, 0, name);
});

test('music notes, balloons and "Zzz" stay visible', () => {
  const head = (x, y, rx = 14, ry = 10) => stroke(Array.from({ length: 25 }, (_, i) => [x + rx * Math.cos(i / 12 * Math.PI), y + ry * Math.sin(i / 12 * Math.PI)]), { width: 5 });
  const note = (x, y) => [head(x, y), stroke([[x + 13, y], [x + 13, y - 62]], { width: 5 }), stroke([[x + 13, y - 62], [x + 26, y - 46], [x + 22, y - 32]], { width: 5 })];
  assert.equal(hiddenIn([...note(0, 0), ...note(32, 4)]).size, 0, 'two notes side by side');
  const balloons = [head(0, 0, 30, 36), head(62, 6, 30, 36), stroke([[0, 36], [18, 110], [32, 170]]), stroke([[62, 42], [44, 112], [32, 170]])];
  assert.equal(hiddenIn(balloons).size, 0, 'two balloons on strings');
  const z = (x, y, k) => stroke([[x, y], [x + k, y], [x, y + k], [x + k, y + k]]);
  assert.equal(hiddenIn([z(0, 0, 40), z(52, 14, 28), z(90, 20, 26)]).size, 0, 'Zzz');
});

test('telling somebody to kill themselves is hidden, and words that look like it are not', () => {
  atLeast(1, 'kill yourself', 21, (R, w, h) => write(R, w, h), ['kill yourself', 'killyourself', 'kill urself'], Object.keys(HANDS));
  atLeast(0.6, 'kys', 22, (R, w, h) => write(R, w, h), ['kys'], Object.keys(HANDS));
  const R = random(23);
  for (const word of ['keys', 'sky', 'skys', 'kiss', 'toys', 'eyes', 'kids', 'yourself', 'be yourself', 'love yourself', 'help yourself', 'kill', 'skill']) {
    for (const hand of Object.keys(HANDS)) assert.equal(hiddenIn(write(R, word, HANDS[hand])).size, 0, `${word} (${hand})`);
  }
});
