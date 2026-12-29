// Scale-proportional OKLCH gradient shift for large drawings covering smaller ones.
// Mirrors the perceptual OKLCH field style of the canvas while keeping small scale changes subtle.

const FIELD_CELL = 2400; // screen px per noise cell (lush continuous sweep across viewport)
const GRAD_INTERIOR = 16;
const GRAD_SIZE = GRAD_INTERIOR + 2; // 1px border padding guarantees exact seamless tile edges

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
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);
  const a = hash(ix, iy, k, ch);
  const b = hash(ix + 1, iy, k, ch);
  const c = hash(ix, iy + 1, k, ch);
  const d = hash(ix + 1, iy + 1, k, ch);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

// Smooth multi-scale world field (continuous across x, y, and zoom z).
function layeredField(wx, wy, z, ch) {
  const k = Math.floor(z / 3);
  const f = smooth(z / 3 - k);
  const w0 = FIELD_CELL / (8 ** k);
  const w1 = FIELD_CELL / (8 ** (k + 1));
  const v0 = noise2d(wx / w0 + 0.43, wy / w0 + 0.71, k, ch);
  const v1 = noise2d(wx / w1 + 0.43, wy / w1 + 0.71, k + 1, ch);
  return v0 * (1 - f) + v1 * f;
}

function srgbToLinear(c255) {
  const v = clamp01(c255 / 255);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb255(v) {
  const c = clamp01(v);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * (c ** (1 / 2.4)) - 0.055;
  return Math.round(255 * clamp01(s));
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

function oklchToLinear(L, C, h) {
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const n = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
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

export function oklchToSrgb(L, C, h) {
  const cL = clamp01(L);
  let rgb = oklchToLinear(cL, C, h);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) * 0.5;
      if (inGamut(oklchToLinear(cL, mid, h))) lo = mid;
      else hi = mid;
    }
    rgb = oklchToLinear(cL, lo, h);
  }
  return [linearToSrgb255(rgb[0]), linearToSrgb255(rgb[1]), linearToSrgb255(rgb[2])];
}

export function hexLightness(hex) {
  const [r, g, b] = parseHexColor(hex);
  return srgbToOklch(r, g, b).L;
}

/**
 * Shift strength (0..0.92) grows smoothly with the scale gap between covering macro and buried drawing,
 * and fades in continuously as the viewer zooms in past the covering drawing.
 * Small scale differences keep the covering drawing close to its original color.
 */
export function computeMacroShiftStrength(scaleDiff, zoomDepth) {
  if (!(scaleDiff > 0.6) || !(zoomDepth > 1.0)) return 0;
  const u = clamp01((scaleDiff - 0.6) / 6.0);
  const scaleFactor = 0.92 * (u ** 1.35);
  const zoomReveal = smooth((zoomDepth - 1.0) / 2.2);
  return scaleFactor * zoomReveal;
}

/**
 * Compute the gradient-shifted RGB color of a covering macro stroke at world point (wx, wy, tileZ).
 * Shifts perceptually in OKLCH away from the buried drawing's lightness so the original colors
 * of the buried drawing stay crisp and readable without any cutout halo.
 */
export function shiftedMacroRgb(macroOklch, fineL, wx, wy, tileZ, strength) {
  const s = clamp01(strength);
  if (s <= 0.001) return oklchToSrgb(macroOklch.L, macroOklch.C, macroOklch.h);

  const nL = smooth((layeredField(wx, wy, tileZ, 0) - 0.5) * 1.65 + 0.5);
  const nH = layeredField(wx, wy, tileZ, 1);

  // Push target lightness away from buried drawing lightness for clean natural contrast
  const targetL = fineL < 0.52
    ? 0.66 + nL * 0.28 // dark buried drawing -> luminous pastel/light gradient backdrop
    : 0.14 + nL * 0.28; // light buried drawing -> rich deep atmospheric gradient backdrop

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
  return oklchToSrgb(L, C, h);
}

let sharedGradCanvas = null;
let sharedGradCtx = null;
let sharedGradImg = null;

function ensureGradSurface() {
  if (!sharedGradCanvas && typeof document !== 'undefined') {
    sharedGradCanvas = document.createElement('canvas');
    sharedGradCanvas.width = GRAD_SIZE;
    sharedGradCanvas.height = GRAD_SIZE;
    sharedGradCtx = sharedGradCanvas.getContext('2d');
    sharedGradImg = sharedGradCtx.createImageData(GRAD_SIZE, GRAD_SIZE);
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

/**
 * Recolors painted macro pixels on `mctx` (size `res x res`) in-place using `source-atop`
 * with a seamless world-space OKLCH gradient field, preserving exact brush alpha & texture.
 */
export function applyMacroGradientShift(mctx, res, macroColor, fineL, ox, oy, worldSize, tileZ, strength) {
  if (!(strength > 0.005)) return;
  const surface = ensureGradSurface();
  if (!surface || !sharedGradCtx || !sharedGradImg) return;

  const [mr, mg, mb] = parseHexColor(macroColor);
  const macroOklch = srgbToOklch(mr, mg, mb);
  const data = sharedGradImg.data;
  const step = worldSize / GRAD_INTERIOR;

  for (let iy = 0; iy < GRAD_SIZE; iy++) {
    const wy = oy + (iy - 0.5) * step;
    for (let ix = 0; ix < GRAD_SIZE; ix++) {
      const wx = ox + (ix - 0.5) * step;
      const [r, g, b] = shiftedMacroRgb(macroOklch, fineL, wx, wy, tileZ, strength);
      const off = (iy * GRAD_SIZE + ix) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = 255;
    }
  }

  sharedGradCtx.putImageData(sharedGradImg, 0, 0);

  mctx.save();
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.globalCompositeOperation = 'source-atop';
  mctx.globalAlpha = 1;
  mctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in mctx) mctx.imageSmoothingQuality = 'high';
  mctx.drawImage(surface, 1, 1, GRAD_INTERIOR, GRAD_INTERIOR, 0, 0, res, res);
  mctx.restore();
}
