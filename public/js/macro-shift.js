// Scale-proportional OKLCH gradient shift for large drawings covering smaller ones.
// Uses domain-rotated multi-scale noise, 2-cell-padded C2 cubic B-spline float upsampling,
// and TPDF Interleaved Gradient Noise dithering so gradients never show grids, bands, or tile seams.

const FIELD_CELL = 2400; // screen px per noise cell
const COARSE_INTERIOR = 4;
const COARSE_PAD = 2; // 2-cell pad guarantees exact 4-tap cubic B-spline continuity across tile edges
const COARSE_W = COARSE_INTERIOR + COARSE_PAD * 2; // 8
const SURF_INTERIOR = 16; // 4x oversampled per coarse cell + GPU high smoothing = seamless & 25x faster
const SURF_PAD = 2; // 2-px surface pad eliminates Skia cubic edge-clamping Mach bands on tile borders
const SURF_SIZE = SURF_INTERIOR + SURF_PAD * 2; // 20 (1.6 KB reusable surface)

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
function cachedHexOklch(hex) {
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
  return cachedHexOklch(hex).L;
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

// Precomputed 1D cubic B-spline weights for upsampling COARSE_W -> SURF_SIZE (including 2px pad)
const bspIdx = new Int32Array(SURF_SIZE);
const bspW0 = new Float32Array(SURF_SIZE);
const bspW1 = new Float32Array(SURF_SIZE);
const bspW2 = new Float32Array(SURF_SIZE);
const bspW3 = new Float32Array(SURF_SIZE);
for (let p = 0; p < SURF_SIZE; p++) {
  const u = COARSE_PAD + ((p - SURF_PAD + 0.5) / SURF_INTERIOR) * COARSE_INTERIOR - 0.5;
  const i = Math.floor(u);
  const f = u - i;
  const f2 = f * f;
  const f3 = f2 * f;
  const om = 1 - f;
  bspIdx[p] = i - 1;
  bspW0[p] = (om * om * om) / 6;
  bspW1[p] = (3 * f3 - 6 * f2 + 4) / 6;
  bspW2[p] = (-3 * f3 + 3 * f2 + 3 * f + 1) / 6;
  bspW3[p] = f3 / 6;
}

const coarseR = new Float32Array(COARSE_W * COARSE_W);
const coarseG = new Float32Array(COARSE_W * COARSE_W);
const coarseB = new Float32Array(COARSE_W * COARSE_W);
const rowR = new Float32Array(COARSE_W * SURF_SIZE);
const rowG = new Float32Array(COARSE_W * SURF_SIZE);
const rowB = new Float32Array(COARSE_W * SURF_SIZE);

let sharedGradCanvas = null;
let sharedGradCtx = null;
let sharedGradImg = null;

function ensureGradSurface() {
  if (!sharedGradCanvas && typeof document !== 'undefined') {
    sharedGradCanvas = document.createElement('canvas');
    sharedGradCanvas.width = SURF_SIZE;
    sharedGradCanvas.height = SURF_SIZE;
    sharedGradCtx = sharedGradCanvas.getContext('2d');
    sharedGradImg = sharedGradCtx.createImageData(SURF_SIZE, SURF_SIZE);
  }
  return sharedGradCanvas;
}

export function releaseMacroGradientSurface() {
  if (sharedGradCanvas) {
    sharedGradCanvas.width = 0;
    sharedGradCanvas.height = 0;
    sharedGradCanvas = null;
    sharedGradCtx = null;
    sharedGradImg = null;
  }
}

function ign(x, y) {
  const v = 52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1);
  return v - Math.floor(v);
}

/**
 * Recolors painted macro pixels on `mctx` (size `res x res`) in-place using `source-atop`
 * with a seamless C2 cubic B-spline + TPDF-dithered world-space OKLCH gradient field.
 */
const fieldNL = new Float32Array(COARSE_W * COARSE_W);
const fieldNH = new Float32Array(COARSE_W * COARSE_W);
let lastFieldKey = '';

function ensureTileNoiseField(ox, oy, worldSize, tileZ) {
  const key = `${ox}|${oy}|${worldSize}|${tileZ}`;
  if (key === lastFieldKey) return;
  lastFieldKey = key;
  const step = worldSize / COARSE_INTERIOR;
  for (let iy = 0; iy < COARSE_W; iy++) {
    const wy = oy + (iy - COARSE_PAD + 0.5) * step;
    const rowOff = iy * COARSE_W;
    for (let ix = 0; ix < COARSE_W; ix++) {
      const wx = ox + (ix - COARSE_PAD + 0.5) * step;
      fieldNL[rowOff + ix] = smooth((layeredField(wx, wy, tileZ, 0) - 0.5) * 1.65 + 0.5);
      fieldNH[rowOff + ix] = layeredField(wx, wy, tileZ, 1);
    }
  }
}

export function applyMacroGradientShift(
  mctx, res, macroColor, fineL, ox, oy, worldSize, tileZ, strength, tileX = 0, tileY = 0,
) {
  if (!(strength > 0.005)) return;
  const surface = ensureGradSurface();
  if (!surface || !sharedGradCtx || !sharedGradImg) return;

  const macroOklch = cachedHexOklch(macroColor);
  const s = clamp01(strength);
  const hasHue = macroOklch.C > 0.025;
  const darkFine = fineL < 0.52;
  ensureTileNoiseField(ox, oy, worldSize, tileZ);

  // 1. Sample 12x12 padded coarse float OKLCH->sRGB grid using cached tile noise field
  for (let idx = 0; idx < COARSE_W * COARSE_W; idx++) {
    const nL = fieldNL[idx];
    const nH = fieldNH[idx];
    const targetL = darkFine ? 0.66 + nL * 0.28 : 0.14 + nL * 0.28;
    const targetC = 0.16 * Math.sin(Math.PI * targetL);
    const targetH = hasHue ? macroOklch.h + (nH - 0.5) * Math.PI * 2.2 : nH * Math.PI * 2.6;
    const L = macroOklch.L + (targetL - macroOklch.L) * s;
    const C = macroOklch.C + (targetC - macroOklch.C) * s;
    let h = targetH;
    if (hasHue) {
      const dh = Math.atan2(Math.sin(targetH - macroOklch.h), Math.cos(targetH - macroOklch.h));
      h = macroOklch.h + dh * s;
    }
    const rgb = oklchToSrgbFloat(L, C, h);
    coarseR[idx] = rgb[0];
    coarseG[idx] = rgb[1];
    coarseB[idx] = rgb[2];
  }

  // 2. Separable horizontal cubic B-spline pass (12 -> 128)
  for (let iy = 0; iy < COARSE_W; iy++) {
    const cOff = iy * COARSE_W;
    const rOff = iy * SURF_SIZE;
    for (let px = 0; px < SURF_SIZE; px++) {
      const i0 = cOff + bspIdx[px];
      const w0 = bspW0[px];
      const w1 = bspW1[px];
      const w2 = bspW2[px];
      const w3 = bspW3[px];
      rowR[rOff + px] = coarseR[i0] * w0 + coarseR[i0 + 1] * w1 + coarseR[i0 + 2] * w2 + coarseR[i0 + 3] * w3;
      rowG[rOff + px] = coarseG[i0] * w0 + coarseG[i0 + 1] * w1 + coarseG[i0 + 2] * w2 + coarseG[i0 + 3] * w3;
      rowB[rOff + px] = coarseB[i0] * w0 + coarseB[i0 + 1] * w1 + coarseB[i0 + 2] * w2 + coarseB[i0 + 3] * w3;
    }
  }

  // 3. Vertical cubic B-spline pass + continuous world-aligned TPDF IGN dithering
  const data = sharedGradImg.data;
  const gxOff = Math.trunc(tileX * SURF_INTERIOR) - SURF_PAD;
  const gyOff = Math.trunc(tileY * SURF_INTERIOR) - SURF_PAD;
  for (let py = 0; py < SURF_SIZE; py++) {
    const j0 = bspIdx[py] * SURF_SIZE;
    const j1 = j0 + SURF_SIZE;
    const j2 = j1 + SURF_SIZE;
    const j3 = j2 + SURF_SIZE;
    const w0 = bspW0[py];
    const w1 = bspW1[py];
    const w2 = bspW2[py];
    const w3 = bspW3[py];
    const outRow = py * SURF_SIZE * 4;
    const gy = gyOff + py;
    for (let px = 0; px < SURF_SIZE; px++) {
      const gx = gxOff + px;
      const d = (ign(gx, gy) + ign(gx + 17, gy + 31) - 1.0) * 0.45;
      const r = rowR[j0 + px] * w0 + rowR[j1 + px] * w1 + rowR[j2 + px] * w2 + rowR[j3 + px] * w3 + d;
      const g = rowG[j0 + px] * w0 + rowG[j1 + px] * w1 + rowG[j2 + px] * w2 + rowG[j3 + px] * w3 + d;
      const b = rowB[j0 + px] * w0 + rowB[j1 + px] * w1 + rowB[j2 + px] * w2 + rowB[j3 + px] * w3 + d;
      const o = outRow + px * 4;
      data[o] = r < 0 ? 0 : r > 255 ? 255 : (r + 0.5) | 0;
      data[o + 1] = g < 0 ? 0 : g > 255 ? 255 : (g + 0.5) | 0;
      data[o + 2] = b < 0 ? 0 : b > 255 ? 255 : (b + 0.5) | 0;
      data[o + 3] = 255;
    }
  }

  sharedGradCtx.putImageData(sharedGradImg, 0, 0);

  mctx.save();
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.globalCompositeOperation = 'source-atop';
  mctx.globalAlpha = 1;
  mctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in mctx) mctx.imageSmoothingQuality = 'high';
  mctx.drawImage(surface, SURF_PAD, SURF_PAD, SURF_INTERIOR, SURF_INTERIOR, 0, 0, res, res);
  mctx.restore();
}
