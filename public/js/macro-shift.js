// Shifted color for a large stroke that covers smaller, older art, so the small art stands out.
// The further apart the two scales are, the stronger the shift. Hue and lightness drift slowly with
// the place on the canvas, and depend on nothing else, so every tile computes the same color.

const FIELD_CELL = 2400; // screen px per noise cell

// Non-axis-aligned domain rotation (~36 deg) eliminates square value-noise lattice artifacts
const ROT_C = 0.8090169943749475;
const ROT_S = 0.5877852522924731;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};

function hash(ix, iy, k, ch) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263)
    ^ Math.imul(k + 211, 1274126177) ^ Math.imul(ch + 19, 1597334677);
  h = Math.imul(h ^ (h >>> 15), 2246822519);
  h = Math.imul(h ^ (h >>> 13), 3266489917);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise2d(x, y, k, ch) {
  // Quintic C2 smoothstep removes second-derivative creases along noise cell edges
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const tx = x - ix;
  const ty = y - iy;
  const fx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const fy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const a = hash(ix, iy, k, ch);
  const b = hash(ix + 1, iy, k, ch);
  const c = hash(ix, iy + 1, k, ch);
  const d = hash(ix + 1, iy + 1, k, ch);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function layeredField(wx, wy, z, ch) {
  const rx = wx * ROT_C - wy * ROT_S;
  const ry = wx * ROT_S + wy * ROT_C;
  const k = Math.floor(z / 3);
  const f = smooth(z / 3 - k);
  const w0 = FIELD_CELL / (8 ** k);
  const w1 = FIELD_CELL / (8 ** (k + 1));
  const v0 = noise2d(rx / w0 + 0.43, ry / w0 + 0.71, k, ch);
  const v1 = noise2d(rx / w1 + 0.43, ry / w1 + 0.71, k + 1, ch);
  return v0 * (1 - f) + v1 * f;
}

function srgbToLinear(c255) {
  const v = clamp01(c255 / 255);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

const LIN_SRGB_LUT = new Float32Array(1025);
for (let i = 0; i <= 1024; i++) {
  const c = i / 1024;
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055;
  LIN_SRGB_LUT[i] = 255 * clamp01(s);
}

function linearToSrgbFloat(v) {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  return LIN_SRGB_LUT[(v * 1024 + 0.5) | 0];
}

export function parseHexColor(hex) {
  if (typeof hex !== 'string' || hex.length !== 7 || hex[0] !== '#') return [24, 24, 27];
  const n = Number.parseInt(hex.slice(1), 16);
  if (!Number.isFinite(n)) return [24, 24, 27];
  return [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

export function srgbToOklch(r255, g255, b255) {
  const r = srgbToLinear(r255);
  const g = srgbToLinear(g255);
  const b = srgbToLinear(b255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bk = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { L: clamp01(L), C: Math.hypot(a, bk), h: Math.atan2(bk, a) };
}

function oklchToLinearCS(L, C, cosH, sinH) {
  const a = C * cosH;
  const b = C * sinH;
  const l0 = L + 0.3963377774 * a + 0.2158037573 * b;
  const m0 = L - 0.1055613458 * a - 0.0638541728 * b;
  const n0 = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l0 * l0 * l0;
  const m = m0 * m0 * m0;
  const n = n0 * n0 * n0;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * n,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * n,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * n,
  ];
}

function inGamut(rgb) {
  return rgb[0] >= -1e-6 && rgb[0] <= 1.000001
    && rgb[1] >= -1e-6 && rgb[1] <= 1.000001
    && rgb[2] >= -1e-6 && rgb[2] <= 1.000001;
}

function oklchToSrgbFloat(L, C, h) {
  const cL = clamp01(L);
  const cosH = Math.cos(h);
  const sinH = Math.sin(h);
  let rgb = oklchToLinearCS(cL, C, cosH, sinH);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 6; i++) {
      const mid = (lo + hi) * 0.5;
      if (inGamut(oklchToLinearCS(cL, mid, cosH, sinH))) lo = mid;
      else hi = mid;
    }
    rgb = oklchToLinearCS(cL, lo, cosH, sinH);
  }
  return [linearToSrgbFloat(rgb[0]), linearToSrgbFloat(rgb[1]), linearToSrgbFloat(rgb[2])];
}

export function oklchToSrgb(L, C, h) {
  const f = oklchToSrgbFloat(L, C, h);
  return [Math.round(f[0]), Math.round(f[1]), Math.round(f[2])];
}

const hexOklchCache = new Map();
export function hexOklch(hex) {
  let v = hexOklchCache.get(hex);
  if (!v) {
    const [r, g, b] = parseHexColor(hex);
    v = srgbToOklch(r, g, b);
    if (hexOklchCache.size > 512) hexOklchCache.clear();
    hexOklchCache.set(hex, v);
  }
  return v;
}

export function hexLightness(hex) {
  return hexOklch(hex).L;
}

export function computeMacroShiftStrength(scaleDiff, zoomDepth) {
  if (!(scaleDiff > 0.6) || !(zoomDepth > 1.0)) return 0;
  const u = clamp01((scaleDiff - 0.6) / 6.0);
  const scaleFactor = 0.92 * (u ** 1.35);
  const zoomReveal = smooth((zoomDepth - 1.0) / 2.2);
  return scaleFactor * zoomReveal;
}

function shiftedMacroFloat(macroOklch, fineL, wx, wy, tileZ, strength) {
  const s = clamp01(strength);
  if (s <= 0.001) return oklchToSrgbFloat(macroOklch.L, macroOklch.C, macroOklch.h);

  const nL = smooth((layeredField(wx, wy, tileZ, 0) - 0.5) * 1.65 + 0.5);
  const nH = layeredField(wx, wy, tileZ, 1);

  const targetL = fineL < 0.52
    ? 0.66 + nL * 0.28
    : 0.14 + nL * 0.28;

  const targetC = 0.16 * Math.sin(Math.PI * targetL);
  const hasHue = macroOklch.C > 0.025;
  const targetH = hasHue
    ? macroOklch.h + (nH - 0.5) * Math.PI * 2.2
    : nH * Math.PI * 2.6;

  const L = macroOklch.L + (targetL - macroOklch.L) * s;
  const C = macroOklch.C + (targetC - macroOklch.C) * s;
  let h = targetH;
  if (hasHue) {
    const dh = Math.atan2(Math.sin(targetH - macroOklch.h), Math.cos(targetH - macroOklch.h));
    h = macroOklch.h + dh * s;
  }
  return oklchToSrgbFloat(L, C, h);
}

export function shiftedMacroRgb(macroOklch, fineL, wx, wy, tileZ, strength) {
  const f = shiftedMacroFloat(macroOklch, fineL, wx, wy, tileZ, strength);
  return [Math.round(f[0]), Math.round(f[1]), Math.round(f[2])];
}
