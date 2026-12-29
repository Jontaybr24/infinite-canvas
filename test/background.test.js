import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundAt } from '../public/shared/background.js';

// Perceptual (OKLab) distance; about 0.02 is a just-noticeable difference side by side.
const lab = (rgb) => {
  const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const distance = (a, b) => { const p = lab(a), q = lab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };

test('home view is white, even on a 4K screen', () => {
  for (let x = -1920; x <= 1920; x += 120) for (let y = -1080; y <= 1080; y += 120) {
    assert.ok(Math.min(...backgroundAt(x, y, 1)) >= 248, `${x},${y}: ${backgroundAt(x, y, 1)}`);
  }
});

test('exploring reaches white, black and every hue', () => {
  let lo = 255, hi = 0; const hues = new Set();
  for (let i = 0; i < 40000; i++) {
    const zoom = 2 ** (((i * 0.618) % 1) * 20 - 11), r = (i * 37) % 60000, a = i * 2.399;
    const [R, G, B] = backgroundAt((r * Math.cos(a)) / zoom, (r * Math.sin(a)) / zoom, zoom);
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    lo = Math.min(lo, mx); hi = Math.max(hi, mn);
    if (mx - mn > 40) {
      const h = mx === R ? ((G - B) / (mx - mn) + 6) % 6 : mx === G ? (B - R) / (mx - mn) + 2 : (R - G) / (mx - mn) + 4;
      hues.add(Math.floor(h * 2) % 12);
    }
  }
  assert.ok(lo <= 6, `darkest ${lo}`); assert.ok(hi >= 250, `lightest ${hi}`);
  assert.equal(hues.size, 12);
});

test('small pans and zooms change color only slightly', () => {
  const steps = [];
  for (let i = 0; i < 20000; i++) {
    const zoom = 2 ** (((i * 0.618) % 1) * 20 - 11), x = ((i * 7919) % 90000 - 45000) / zoom, y = ((i * 104729) % 90000 - 45000) / zoom;
    const a = backgroundAt(x, y, zoom);
    for (const b of [backgroundAt(x + 10 / zoom, y, zoom), backgroundAt(x, y, zoom * 1.01)])
      steps.push(a.every((v, j) => Math.abs(v - b[j]) <= 2) ? 0 : distance(a, b)); // ignore 8-bit rounding
  }
  // 10 px pans / 1% zooms
  steps.sort((p, q) => p - q);
  const p99 = steps[Math.floor(steps.length * 0.99)], worst = steps.at(-1);
  assert.ok(p99 <= 0.02, `p99 step ${p99}`);
  assert.ok(worst <= 0.04, `worst step ${worst}`);
});
