// Drawings that Safe Mode missed on the live site (January 1, 2027), rebuilt as plain figures: round parts
// that are hatched, soft brushes, filled shapes, and "V" for "U". Next to them harmless ones made the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStrokesForNsfw } from '../public/js/nsfw-filter.js';
import { HANDS, random, stroke, write } from './helpers/handwriting.js';

const INK = '#18181b';
const hiddenIn = (strokes) => new Set(analyzeStrokesForNsfw(strokes).flatMap((r) => r.strokeIds));
const allHidden = (strokes) => { const ids = hiddenIn(strokes); return strokes.every((s) => ids.has(s.id)); };
const turned = (lines, a) => lines.map((l) => l.map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]));
const ring = (x, y, rx, ry = rx, n = 25) => Array.from({ length: n }, (_, i) => [x + rx * Math.sin(i / (n - 1) * 2 * Math.PI), y - ry * Math.cos(i / (n - 1) * 2 * Math.PI)]);
const pen = (lines, opts) => lines.map((l) => stroke(l, { width: 4, color: INK, ...opts }));
// Lines through a ring, a little longer than it is wide
const spokes = (x, y, r, n, R) => Array.from({ length: n }, (_, i) => {
  const a = i / n * Math.PI + R() * 0.3, off = (R() - 0.5) * r * 0.8;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [[x + c * r * 1.15 - s * off, y + s * r * 1.15 + c * off], [x - c * r * 1.05 - s * off, y - s * r * 1.05 + c * off]];
});
const soft = (x, y, r, color, opacity = 0.9) => ({ ...stroke([[x - r * 0.2, y], [x + r * 0.2, y - r * 0.1], [x, y + r * 0.2]], { width: r * 1.7, color }), brush: 'airbrush', opacity });

const SHAFT = [[-20, -18], [-16, -80], [-12, -104], [4, -116], [24, -112], [30, -98], [26, -80], [16, -18]];

test('hatching does not hide two rings with a shaft', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const R = random(seed).next;
    for (const a of [0, 0.35, -0.3, 1.5]) {
      for (const n of [2, 4, 6]) {
        const lines = [ring(-25, 0, 25), ring(25, 2, 23), SHAFT, [[6, -112], [2, -92]], ...spokes(-25, 0, 25, n, R), ...spokes(25, 2, 23, n, R)];
        assert.ok(allHidden(pen(turned(lines, a))), `seed ${seed}, turned ${a}, ${n} lines`);
      }
    }
  }
});

test('hatched round things in harmless drawings stay visible', () => {
  const R = random(5).next;
  const wheel = (x, y, r, n = 5) => [ring(x, y, r), ...spokes(x, y, r, n, R)];
  const things = {
    bicycle: [...wheel(-60, 0, 34), ...wheel(60, 0, 34), [[-60, 0], [-20, -50], [40, -50], [0, 0], [-60, 0]], [[0, 0], [-25, -62]], [[60, 0], [38, -66], [50, -70]], [[-36, -62], [-14, -62]]],
    car: [...wheel(-45, 0, 16), ...wheel(45, 0, 16), [[-80, -4], [-80, -30], [-40, -34], [-26, -58], [26, -58], [42, -34], [80, -28], [80, -4], [-80, -4]]],
    glasses: [...wheel(-32, 0, 26), ...wheel(32, 0, 26), [[-6, -4], [0, -8], [6, -4]], [[-58, -2], [-84, -20]], [[58, -2], [84, -20]]],
    cherries: [...wheel(-28, 0, 22), ...wheel(28, 4, 22), [[-28, -22], [-10, -70], [6, -96]], [[28, -18], [20, -60], [6, -96]]],
    'two balls of wool': [...wheel(-28, 0, 24, 7), ...wheel(28, 0, 24, 7)],
    owl: [...wheel(-20, 0, 18), ...wheel(20, 0, 18), ring(0, 30, 52, 70), [[-6, 18], [0, 30], [6, 18]]],
  };
  for (const [name, lines] of Object.entries(things)) assert.equal(hiddenIn(pen(lines)).size, 0, name);
});

test('two soft discs with a darker spot in the middle of each are hidden', () => {
  for (const [disc, spot] of [['#f08070', '#ee5555'], ['#e0ac69', '#8d5524'], ['#ffdbac', '#ff5d8f'], ['#8d5524', '#4a2511']]) {
    for (const k of [0.3, 1, 2]) {
      const one = (x) => [soft(x, 0, 42 * k, disc), soft(x - 2 * k, 2 * k, 13 * k, spot)];
      assert.ok(allHidden([...one(-43 * k), ...one(43 * k)]), `${disc} ${k}`);
      // Several passes of the brush
      assert.ok(allHidden([...one(-43 * k), soft(-38 * k, 5 * k, 40 * k, disc), ...one(43 * k), soft(46 * k, -4 * k, 41 * k, disc)]), `${disc} ${k} twice`);
    }
  }
});

test('soft dots and eyes stay visible', () => {
  const at = (x, y, r, ...colors) => colors.map((c, i) => soft(x, y, r * (1 - i * 0.65), c));
  const things = {
    eyes: [...at(-43, 0, 40, '#ffffff', '#18181b'), ...at(43, 0, 40, '#ffffff', '#18181b')],
    'blue pair': [...at(-43, 0, 40, '#48cae4', '#0077b6'), ...at(43, 0, 40, '#48cae4', '#0077b6')],
    'rosy cheeks': [soft(-60, 0, 20, '#ff8fab'), soft(60, 0, 20, '#ff8fab')],
    'clouds at sunset': [soft(-40, 0, 40, '#f08070'), soft(0, -14, 44, '#f08070'), soft(44, 0, 38, '#f08070')],
    'a face with eyes and a mouth': [...at(-43, 0, 40, '#f08070', '#18181b'), ...at(43, 0, 40, '#f08070', '#18181b'), stroke([[-40, 70], [0, 92], [40, 70]], { color: INK })],
    flowers: [0, 1, 2, 3].flatMap((i) => at(i * 86, 0, 42, '#f08070', '#ee5555')),
  };
  for (const [name, strokes] of Object.entries(things)) assert.equal(hiddenIn(strokes).size, 0, name);
});

// A pointed shape, filled by going up and down
const lens = (w, h) => [...Array.from({ length: 13 }, (_, i) => [-w * Math.sin(i / 12 * Math.PI), -h + i / 6 * h]), ...Array.from({ length: 13 }, (_, i) => [w * Math.sin(i / 12 * Math.PI), h - i / 6 * h])];
const fill = (w, h, n = 9) => Array.from({ length: n * 2 }, (_, i) => { const y = -h * 0.8 + 1.6 * h * i / (n * 2 - 1); const r = w * 0.75 * (1 - (y / h) ** 2); return [i % 2 ? r : -r, y]; });
const ticks = (w, h, R, n = 10) => Array.from({ length: n }, () => { const y = (R() - 0.5) * h * 1.2, x = (R() - 0.5) * w * (1.6 - Math.abs(y / h)); return [[x + 2, y - h * 0.1], [x - 2, y + h * 0.1]]; });

test('a pointed pink shape with a spot at its end and lines along it is hidden', () => {
  for (const a of [0, 0.15, -0.5]) {
    for (const [skin, inner, spot] of [['#ff6b81', '#e63946', '#d6249f'], ['#f28482', '#d62828', '#c2185b']]) {
      const R = random(3).next;
      const strokes = [...pen(turned([lens(32, 75)], a), { color: skin }), ...pen(turned([fill(32, 75)], a), { color: skin, width: 12 }),
        ...pen(turned([[[-4, -20], [5, 10], [-3, 40]]], a), { color: inner, width: 14 }), ...pen(turned([ring(0, -56, 5, 5, 9)], a), { color: spot, width: 6 }),
        ...pen(turned(ticks(32, 75, R), a))];
      assert.ok(allHidden(strokes), `turned ${a} ${skin}`);
    }
  }
});

test('leaves, flames, feathers, fish and strawberries stay visible', () => {
  const R = random(9).next;
  const veins = Array.from({ length: 6 }, (_, i) => [[0, -50 + i * 18], [i % 2 ? 20 : -20, -60 + i * 18]]);
  const things = {
    'autumn leaf': [...pen([lens(34, 75)], { color: '#d62828' }), ...pen([fill(34, 75)], { color: '#d62828', width: 12 }), ...pen([[[0, -70], [0, 110]], ...veins])],
    'pink feather': [...pen([lens(20, 80)], { color: '#ff8fab' }), ...pen([[[0, -75], [0, 120]], ...veins], { color: '#c9184a' })],
    flame: [...pen([lens(30, 60)], { color: '#d62828' }), ...pen([fill(30, 60)], { color: '#e85d04', width: 12 }), ...pen([lens(14, 30)], { color: '#ffba08', width: 8 })],
    fish: [...pen(turned([lens(30, 70)], 1.57), { color: '#ff6b81' }), ...pen([ring(-46, -4, 4, 4, 9)], {}), ...pen([[[68, 0], [100, -26], [100, 26], [68, 0]]], { color: '#ff6b81' }), ...pen(turned(ticks(28, 50, R, 6), 1.57), { color: '#e63946' })],
    strawberry: [...pen([ring(0, 0, 40, 52)], { color: '#e63946' }), ...pen([fill(40, 52)], { color: '#e63946', width: 12 }), ...pen(ticks(36, 48, R), { color: '#ffd166' }), ...pen([[[-24, -50], [0, -64], [24, -50]]], { color: '#386641' })],
    surfboard: [...pen([lens(26, 90)], { color: '#ff5d8f' }), ...pen([[[0, -85], [0, 85]]], { color: '#ffffff' })],
  };
  for (const [name, strokes] of Object.entries(things)) assert.equal(hiddenIn(strokes).size, 0, name);
});

test('"V" for "U" and two passes of the pen do not save a word', () => {
  for (const word of ['CVNT', 'cvnt', 'cvnts', 'FVCK', 'fvcking', 'kunt']) {
    let found = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const once = write(random(seed), word, HANDS[seed % 2 ? 'caps' : 'print']);
      const again = once.map((s) => stroke(s._pts.map((p) => [p.x + 1, p.y + 1]), { color: '#ffd166', width: 3 }));
      if (allHidden(once)) found++;
      if (allHidden([...once, ...again])) found++;
    }
    assert.ok(found >= 9, `${word}: ${found} of 12`);
  }
});

// The same four drawings with their lines where they were on the site
const SEEN = {
  word: () => [
    ...pen([[[660, 458], [610, 470], [570, 510], [570, 550], [610, 580], [668, 582]], [[708, 480], [728, 630], [812, 488]],
      [[832, 628], [864, 470], [902, 662], [950, 490]], [[948, 490], [1040, 494], [1112, 510]], [[1006, 530], [1010, 690]]], { width: 30 }),
    ...pen([[[655, 464], [600, 480], [560, 520], [565, 560], [605, 582], [670, 585]], [[705, 488], [725, 640], [815, 522]],
      [[826, 630], [862, 495], [886, 642], [945, 515]], [[970, 512], [1080, 512]], [[1000, 540], [1016, 590], [1018, 680]]], { width: 16, color: '#e0a100' }),
  ],
  outline: () => pen([
    [[108, 395], [120, 310], [140, 220], [165, 155], [215, 90], [265, 55], [340, 50], [400, 65], [465, 88], [485, 125], [490, 165], [475, 210], [425, 285], [385, 345], [362, 392]],
    [[378, 65], [358, 142]],
    [[115, 408], [75, 480], [66, 540], [80, 600], [120, 638], [180, 630], [255, 580], [262, 520], [235, 470], [190, 435], [115, 408]],
    [[355, 408], [290, 465], [262, 520], [275, 590], [310, 640], [355, 660], [405, 640], [435, 580], [436, 500], [410, 450], [355, 408]],
    [[92, 405], [140, 470]], [[196, 450], [175, 498]], [[48, 494], [150, 505], [258, 515]], [[78, 550], [170, 550], [258, 522]], [[110, 522], [140, 556]],
    [[200, 515], [205, 572]], [[160, 528], [205, 605]], [[132, 570], [110, 655]], [[312, 458], [325, 590]], [[366, 468], [420, 476]], [[268, 515], [350, 500], [455, 524]],
    [[268, 545], [350, 548], [436, 535]], [[340, 530], [330, 585]], [[362, 510], [415, 545]], [[362, 575], [410, 610], [456, 622]], [[360, 602], [342, 695]],
    [[306, 618], [250, 686]], [[328, 405], [384, 398]], [[358, 410], [338, 442]],
  ], { width: 11 }),
  discs: () => [soft(460, 1070, 135, '#f07f6a'), soft(490, 1072, 130, '#f07f6a'), soft(480, 1086, 44, '#ee5050'), soft(476, 1092, 15, '#b86868'),
    soft(742, 1080, 135, '#f07f6a'), soft(758, 1084, 43, '#ee5050'), soft(764, 1092, 15, '#b86868')],
  pointed: () => [
    ...pen([[[125, 775], [90, 850], [50, 940], [35, 1020], [40, 1110], [55, 1200], [88, 1230], [110, 1190], [165, 1135], [205, 1075], [230, 995], [220, 920], [180, 815], [125, 775]]], { color: '#ff4d5a', width: 5 }),
    ...pen([[[118, 795], [75, 940], [170, 860], [60, 1040], [200, 940], [55, 1150], [205, 1030], [75, 1190], [150, 1110]]], { color: '#ff6b81', width: 36 }),
    ...pen([[[108, 900], [102, 980], [105, 1060]], [[142, 850], [155, 980]]], { color: '#f04848', width: 30 }),
    ...pen([[[134, 828], [139, 832]]], { color: '#d6247f', width: 32 }),
    ...pen([[[118, 820], [106, 890]], [[82, 890], [80, 980]], [[150, 860], [170, 935]], [[170, 850], [195, 935]], [[55, 970], [72, 1030]], [[205, 950], [205, 1010]], [[95, 1030], [95, 1090]],
      [[50, 1040], [60, 1140]], [[160, 1005], [125, 1150]], [[175, 1005], [200, 1080]], [[68, 1120], [88, 1200]], [[155, 1020], [158, 1188]], [[70, 1070], [75, 1110]]], { width: 7 }),
  ],
};

test('the four drawings from the site are hidden, in any order and also at the last stroke', () => {
  for (const [name, make] of Object.entries(SEEN)) {
    const strokes = make();
    assert.ok(allHidden(strokes), name);
    const last = strokes[strokes.length - 1];
    const ids = new Set(analyzeStrokesForNsfw(strokes, { focusIds: new Set([last.id]) }).flatMap((r) => r.strokeIds));
    assert.ok(ids.size >= strokes.length * 0.8, `${name}, last stroke`);
  }
});

test('words next to "cvnt" stay visible', () => {
  for (const word of ['cent', 'cents', 'aunt', 'count', 'hunt', 'event', 'went', 'cant', 'vent', 'front', 'grunt', 'covent']) {
    for (let seed = 1; seed <= 4; seed++) {
      assert.equal(hiddenIn(write(random(seed), word, HANDS[seed % 2 ? 'caps' : 'print'])).size, 0, `${word} ${seed}`);
    }
  }
});
