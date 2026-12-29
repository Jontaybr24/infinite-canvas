// The hidden color field. Pure functions, used by the browser and by tests.
// Home (0,0 at zoom 1) is white; color fades in with distance panned OR zoomed.
// Never mention this effect in any UI text.
const CELL = 8000;        // screen px per noise cell: bigger = subtler
const HOME_RADIUS = 2000; // world units
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };

function hash(ix, iy, k, ch) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263)
    ^ Math.imul(k + 101, 1274126177) ^ Math.imul(ch + 7, 1597334677);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise(x, y, k, ch) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = smooth(x - ix), fy = smooth(y - iy);
  const a = hash(ix, iy, k, ch), b = hash(ix + 1, iy, k, ch);
  const c = hash(ix, iy + 1, k, ch), d = hash(ix + 1, iy + 1, k, ch);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

// Every three zoom doublings have their own noise layer, cross-faded.
function layered(x, y, s, ch) {
  const k = Math.floor(s / 3), f = smooth(s / 3 - k);
  const at = (n) => { const w = CELL / 8 ** n; return noise(x / w + 0.37, y / w + 0.61, n, ch); };
  return at(k) * (1 - f) + at(k + 1) * f;
}

function oklchToLinear(L, C, h) {
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const n = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * n,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * n,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * n,
  ];
}
const inGamut = (rgb) => rgb.every((v) => v >= -1e-6 && v <= 1.000001);
const encode = (v) => {
  v = clamp01(v);
  return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
};

/** Background at world point (x, y) seen at `zoom` (screen px per world unit). Returns [r,g,b] 0-255. */
export function backgroundAt(x, y, zoom) {
  const s = Math.log2(zoom);
  const d = Math.hypot(Math.log2(1 + Math.hypot(x, y) / HOME_RADIUS) / 4, s / 5);
  const reveal = smooth((d - 0.25) / 0.85);
  if (reveal === 0) return [255, 255, 255];
  const t = reveal * smooth((layered(x, y, s, 0) - 0.5) * 1.8 + 0.5); // 0 white .. 1 black
  const hue = layered(x, y, s, 1) * Math.PI * 2.6;
  const L = 1 - t;
  const C = 0.19 * Math.sin(Math.PI * t);
  let rgb = oklchToLinear(L, C, hue);
  if (!inGamut(rgb)) { // bisect, so chroma stays continuous (no visible steps)
    let lo = 0, hi = C;
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToLinear(L, mid, hue))) lo = mid; else hi = mid;
    }
    rgb = oklchToLinear(L, lo, hue);
  }
  return rgb.map(encode);
}
