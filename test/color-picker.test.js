import test from 'node:test';
import assert from 'node:assert/strict';
import { hexToHsv, hsvToHex, parseHexInput } from '../public/js/color-picker.js';
import { brushCursorDiameter } from '../public/js/brush-cursor.js';

test('brushCursorDiameter reflects each brush footprint so paint stays inside the hover ring', () => {
  assert.ok(brushCursorDiameter(20, 'pen') >= 24);
  assert.equal(brushCursorDiameter(20, 'marker'), 20);
  assert.ok(brushCursorDiameter(20, 'spray') >= 58);
  assert.equal(brushCursorDiameter(1, 'marker'), 4);
});

test('hexToHsv and hsvToHex round-trip primary, neutral, and hyperspace colors', () => {
  const samples = ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#38bdf8', '#a855f7', '#18181b'];
  for (const hex of samples) {
    const hsv = hexToHsv(hex);
    assert.equal(hsvToHex(hsv.h, hsv.s, hsv.v), hex);
  }
});

test('parseHexInput accepts 3-digit and 6-digit hex with or without # and rejects invalid input', () => {
  assert.equal(parseHexInput('#38BDF8'), '#38bdf8');
  assert.equal(parseHexInput('a855f7'), '#a855f7');
  assert.equal(parseHexInput('#0cf'), '#00ccff');
  assert.equal(parseHexInput('f0a'), '#ff00aa');
  assert.equal(parseHexInput('not-a-color'), null);
  assert.equal(parseHexInput('#12345'), null);
});
