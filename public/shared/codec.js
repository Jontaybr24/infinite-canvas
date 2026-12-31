// Stroke encode/decode, path simplification, and ink/bbox calculation.
// Shared between browser and server (pure JS, no Node-only globals).

import { BRUSH_META_MAP } from './brushes/meta.js';

export const CODEC_LIMITS = Object.freeze({
  WORLD_MIN: -(2 ** 30),
  WORLD_MAX: 2 ** 30,
  Q_MIN: (1 / (8 * (2 ** 12))) * 0.999,
  Q_MAX: (1 / (8 * (2 ** -11))) * 1.001,
  STROKE_MAX_POINTS: 2000,
  STROKE_MAX_BYTES: 8 * 1024,
  STROKE_ROW_OVERHEAD_BYTES: 48,
  STROKE_MIN_WIDTH: 0.05,
  STROKE_MAX_WIDTH: 400,
  STROKE_MIN_OPACITY: 0.05,
  STROKE_MAX_OPACITY: 1,
  INK_BASE_COST: 200,
});

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) B64_LUT[B64_CHARS.charCodeAt(i)] = i;

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function toBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < u8.length; i += 3) {
    const a = u8[i];
    const hasB = i + 1 < u8.length;
    const hasC = i + 2 < u8.length;
    const b = hasB ? u8[i + 1] : 0;
    const c = hasC ? u8[i + 2] : 0;
    const trip = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(trip >>> 18) & 63];
    out += B64_CHARS[(trip >>> 12) & 63];
    out += hasB ? B64_CHARS[(trip >>> 6) & 63] : '=';
    out += hasC ? B64_CHARS[trip & 63] : '=';
  }
  return out;
}

export function fromBase64(str) {
  if (typeof str !== 'string') throw new Error('Invalid base64');
  const len = str.length;
  if (len === 0) return new Uint8Array(0);
  if (len % 4 !== 0) throw new Error('Invalid base64 length');
  let pad = 0;
  if (str[len - 1] === '=') pad++;
  if (str[len - 2] === '=') pad++;
  const outLen = (len / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  decodeBase64Into(str, out, len, pad);
  return out;
}

function decodeBase64Into(str, out, len, pad) {
  let oi = 0;
  const mainEnd = pad > 0 ? len - 4 : len;
  for (let i = 0; i < mainEnd; i += 4) {
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    const c2 = str.charCodeAt(i + 2);
    const c3 = str.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) >= 128) throw new Error('Invalid base64 char');
    const v0 = B64_LUT[c0];
    const v1 = B64_LUT[c1];
    const v2 = B64_LUT[c2];
    const v3 = B64_LUT[c3];
    if ((v0 | v1 | v2 | v3) < 0) throw new Error('Invalid base64 char');
    const trip = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[oi++] = (trip >>> 16) & 255;
    out[oi++] = (trip >>> 8) & 255;
    out[oi++] = trip & 255;
  }
  if (pad > 0) {
    const i = mainEnd;
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    const c2 = str.charCodeAt(i + 2);
    const c3 = str.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) >= 128) throw new Error('Invalid base64 char');
    const v0 = B64_LUT[c0];
    const v1 = B64_LUT[c1];
    const p2 = pad >= 2 && c2 === 61;
    const p3 = pad >= 1 && c3 === 61;
    const v2 = p2 ? 0 : B64_LUT[c2];
    const v3 = p3 ? 0 : B64_LUT[c3];
    if ((v0 | v1 | v2 | v3) < 0) throw new Error('Invalid base64 char');
    if (p2 && (v1 & 15) !== 0) throw new Error('Non-zero base64 padding');
    if (!p2 && p3 && (v2 & 3) !== 0) throw new Error('Non-zero base64 padding');
    const trip = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[oi++] = (trip >>> 16) & 255;
    if (!p2) out[oi++] = (trip >>> 8) & 255;
    if (!p3) out[oi++] = trip & 255;
  }
  return oi;
}

function pushVarint(arr, signedInt) {
  if (!Number.isSafeInteger(signedInt)) throw new Error('Delta out of safe integer range');
  let u = signedInt >= 0 ? BigInt(signedInt) << 1n : (BigInt(-signedInt) << 1n) - 1n;
  while (u >= 0x80n) {
    arr.push(Number((u & 0x7fn) | 0x80n));
    u >>= 7n;
  }
  arr.push(Number(u));
}

function readVarint(u8, state) {
  let off = state.offset;
  if (off >= u8.length) throw new Error('Truncated varint');
  const b0 = u8[off++];
  if (b0 < 0x80) {
    state.offset = off;
    return (b0 >>> 1) ^ -(b0 & 1);
  }
  if (off >= u8.length) throw new Error('Truncated varint');
  const b1 = u8[off++];
  if (b1 < 0x80) {
    if (b1 === 0) throw new Error('Non-canonical varint');
    state.offset = off;
    const u = (b0 & 0x7f) | (b1 << 7);
    return (u >>> 1) ^ -(u & 1);
  }
  if (off >= u8.length) throw new Error('Truncated varint');
  const b2 = u8[off++];
  if (b2 < 0x80) {
    if (b2 === 0) throw new Error('Non-canonical varint');
    state.offset = off;
    const u = (b0 & 0x7f) | ((b1 & 0x7f) << 7) | (b2 << 14);
    return (u >>> 1) ^ -(u & 1);
  }
  if (off >= u8.length) throw new Error('Truncated varint');
  const b3 = u8[off++];
  if (b3 < 0x80) {
    if (b3 === 0) throw new Error('Non-canonical varint');
    state.offset = off;
    const u = (b0 & 0x7f) | ((b1 & 0x7f) << 7) | ((b2 & 0x7f) << 14) | (b3 << 21);
    return (u >>> 1) ^ -(u & 1);
  }

  // Fallback to BigInt for 5..8 byte varints (>28 bits)
  let result = BigInt((b0 & 0x7f) | ((b1 & 0x7f) << 7) | ((b2 & 0x7f) << 14) | ((b3 & 0x7f) << 21));
  let shift = 28n;
  let count = 4;
  while (true) {
    if (off >= u8.length) throw new Error('Truncated varint');
    if (count >= 8) throw new Error('Varint too long');
    const b = u8[off++];
    if (b === 0) throw new Error('Non-canonical varint');
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
    count++;
  }
  state.offset = off;
  const signed = (result & 1n) === 0n ? (result >> 1n) : -((result + 1n) >> 1n);
  const num = Number(signed);
  if (!Number.isSafeInteger(num)) throw new Error('Varint overflow');
  return num;
}

export function encodePoints(pts, ox, oy, q) {
  if (!Array.isArray(pts) || pts.length === 0) throw new Error('Empty points');
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(q) || q <= 0) {
    throw new Error('Invalid origin or scale');
  }
  const out = [];
  let px = 0;
  let py = 0;
  let pp = 0;
  for (let i = 0; i < pts.length; i++) {
    const pt = pts[i];
    const ix = Math.round((pt.x - ox) / q);
    const iy = Math.round((pt.y - oy) / q);
    const rawP = pt.p == null ? 0.5 : pt.p;
    const ip = Math.max(0, Math.min(255, Math.round(rawP * 255)));
    pushVarint(out, ix - px);
    pushVarint(out, iy - py);
    pushVarint(out, ip - pp);
    px = ix;
    py = iy;
    pp = ip;
  }
  return new Uint8Array(out);
}

export function decodePoints(bytes, ox, oy, q, limits = CODEC_LIMITS) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length === 0) throw new Error('Empty points');
  if (u8.length > limits.STROKE_MAX_BYTES) throw new Error('Stroke payload too large');
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(q) || q <= 0) {
    throw new Error('Invalid origin or scale');
  }
  const state = { offset: 0 };
  const pts = [];
  let ix = 0;
  let iy = 0;
  let ip = 0;
  while (state.offset < u8.length) {
    if (pts.length >= limits.STROKE_MAX_POINTS) throw new Error('Too many points');
    const dx = readVarint(u8, state);
    const dy = readVarint(u8, state);
    const dp = readVarint(u8, state);
    ix += dx;
    iy += dy;
    ip += dp;
    if (!Number.isSafeInteger(ix) || !Number.isSafeInteger(iy)) throw new Error('Coord overflow');
    if (ip < 0 || ip > 255) throw new Error('Pressure out of range');
    const x = ox + ix * q;
    const y = oy + iy * q;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Non-finite coordinate');
    if (x < limits.WORLD_MIN || x > limits.WORLD_MAX || y < limits.WORLD_MIN || y > limits.WORLD_MAX) {
      throw new Error('Coordinate out of bounds');
    }
    pts.push({ x, y, p: ip / 255 });
  }
  if (pts.length === 0) throw new Error('Empty points');
  return pts;
}

// One whole number per point (used for the depth of 3D strokes), as varint deltas.
export function encodeSteps(values, q) {
  const out = [];
  let prev = 0;
  for (let i = 0; i < values.length; i++) {
    const v = Math.round(values[i] / q);
    pushVarint(out, v - prev);
    prev = v;
  }
  return new Uint8Array(out);
}

export function decodeSteps(bytes, q, count) {
  const state = { offset: 0 };
  const out = new Float64Array(count);
  let v = 0;
  for (let i = 0; i < count; i++) {
    v += readVarint(bytes, state);
    out[i] = v * q;
  }
  if (state.offset !== bytes.length) throw new Error('Wrong number of depths');
  return out;
}

const COMPACT_SCRATCH = new Float64Array(CODEC_LIMITS.STROKE_MAX_POINTS * 3);
const B64_SCRATCH = new Uint8Array(CODEC_LIMITS.STROKE_MAX_BYTES);

// Zero-object-allocation direct decode to relative typed array + padded bbox.
export function decodeRelativeCompact(bytesOrB64, ox, oy, q, width, reach, limits = CODEC_LIMITS) {
  let u8;
  let byteLen;
  if (typeof bytesOrB64 === 'string') {
    const len = bytesOrB64.length;
    if (len === 0) throw new Error('Empty points');
    if (len % 4 !== 0) throw new Error('Invalid base64 length');
    let pad = 0;
    if (bytesOrB64[len - 1] === '=') pad++;
    if (bytesOrB64[len - 2] === '=') pad++;
    byteLen = (len / 4) * 3 - pad;
    if (byteLen > limits.STROKE_MAX_BYTES) throw new Error('Stroke payload too large');
    u8 = byteLen <= B64_SCRATCH.length ? B64_SCRATCH : new Uint8Array(byteLen);
    decodeBase64Into(bytesOrB64, u8, len, pad);
  } else {
    u8 = bytesOrB64 instanceof Uint8Array ? bytesOrB64 : new Uint8Array(bytesOrB64);
    byteLen = u8.length;
  }
  if (byteLen === 0) throw new Error('Empty points');
  if (byteLen > limits.STROKE_MAX_BYTES) throw new Error('Stroke payload too large');
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(q) || q <= 0) {
    throw new Error('Invalid origin or scale');
  }
  const state = { offset: 0 };
  let ix = 0;
  let iy = 0;
  let ip = 0;
  let n = 0;
  let minDx = Infinity;
  let maxDx = -Infinity;
  let minDy = Infinity;
  let maxDy = -Infinity;
  let maxAbs = 0;

  let off = 0;
  const maxPts = limits.STROKE_MAX_POINTS;
  const wMin = limits.WORLD_MIN;
  const wMax = limits.WORLD_MAX;

  while (off < byteLen) {
    if (n >= maxPts) throw new Error('Too many points');
    let b = u8[off];
    if (b < 0x80) {
      ix += (b >>> 1) ^ -(b & 1);
      off++;
    } else {
      state.offset = off;
      ix += readVarint(u8, state);
      off = state.offset;
    }
    if (off < byteLen && (b = u8[off]) < 0x80) {
      iy += (b >>> 1) ^ -(b & 1);
      off++;
    } else {
      state.offset = off;
      iy += readVarint(u8, state);
      off = state.offset;
    }
    if (off < byteLen && (b = u8[off]) < 0x80) {
      ip += (b >>> 1) ^ -(b & 1);
      off++;
    } else {
      state.offset = off;
      ip += readVarint(u8, state);
      off = state.offset;
    }
    if (!Number.isSafeInteger(ix) || !Number.isSafeInteger(iy)) throw new Error('Coord overflow');
    if (ip < 0 || ip > 255) throw new Error('Pressure out of range');
    const dx = ix * q;
    const dy = iy * q;
    const x = ox + dx;
    const y = oy + dy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Non-finite coordinate');
    if (x < wMin || x > wMax || y < wMin || y > wMax) {
      throw new Error('Coordinate out of bounds');
    }
    const j = n * 3;
    COMPACT_SCRATCH[j] = dx;
    COMPACT_SCRATCH[j + 1] = dy;
    COMPACT_SCRATCH[j + 2] = ip / 255;
    if (dx < minDx) minDx = dx;
    if (dx > maxDx) maxDx = dx;
    if (dy < minDy) minDy = dy;
    if (dy > maxDy) maxDy = dy;
    const adx = dx < 0 ? -dx : dx;
    const ady = dy < 0 ? -dy : dy;
    if (adx > maxAbs) maxAbs = adx;
    if (ady > maxAbs) maxAbs = ady;
    n++;
  }
  if (n === 0) throw new Error('Empty points');

  const len = n * 3;
  const relPts = maxAbs > 1e5 * q ? new Float64Array(len) : new Float32Array(len);
  for (let i = 0; i < len; i++) relPts[i] = COMPACT_SCRATCH[i];

  const pad = width * reach;
  const minx = ox + minDx - pad;
  const maxx = ox + maxDx + pad;
  const miny = oy + minDy - pad;
  const maxy = oy + maxDy + pad;
  return {
    relPts,
    count: n,
    bbox: { minx, maxx, miny, maxy, extent: Math.max(maxx - minx, maxy - miny) },
  };
}

export function drawZoomFromQ(q) {
  return 1 / (8 * q);
}

export function inkCost(length, width, baseCost = CODEC_LIMITS.INK_BASE_COST, q = 0.125) {
  const drawZoom = drawZoomFromQ(q);
  return length * width * drawZoom * drawZoom + baseCost;
}

export function measurePoints(pts, width, reach) {
  let minx = Infinity;
  let maxx = -Infinity;
  let miny = Infinity;
  let maxy = -Infinity;
  let length = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minx) minx = p.x;
    if (p.x > maxx) maxx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.y > maxy) maxy = p.y;
    if (i > 0) {
      length += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
    }
  }
  const pad = width * reach;
  const pMinx = minx - pad;
  const pMaxx = maxx + pad;
  const pMiny = miny - pad;
  const pMaxy = maxy + pad;
  const extent = Math.max(pMaxx - pMinx, pMaxy - pMiny);
  return { minx: pMinx, maxx: pMaxx, miny: pMiny, maxy: pMaxy, extent, length };
}

export function validateAndDecodeStroke(raw, limits = CODEC_LIMITS) {
  if (!raw || typeof raw !== 'object') {
    const err = new Error('Stroke must be an object');
    err.status = 400;
    throw err;
  }
  const { brush, color, opacity, width, seed, ox, oy, q, pts } = raw;
  const meta = typeof brush === 'string' && Object.hasOwn(BRUSH_META_MAP, brush) ? BRUSH_META_MAP[brush] : null;
  if (!meta) {
    const err = new Error('Unknown brush');
    err.status = 400;
    throw err;
  }
  if (typeof color !== 'string' || !COLOR_RE.test(color)) {
    const err = new Error('Invalid color');
    err.status = 400;
    throw err;
  }
  if (typeof opacity !== 'number' || !Number.isFinite(opacity)
    || opacity < limits.STROKE_MIN_OPACITY || opacity > limits.STROKE_MAX_OPACITY) {
    const err = new Error('Invalid opacity');
    err.status = 400;
    throw err;
  }
  if (typeof q !== 'number' || !Number.isFinite(q) || q < limits.Q_MIN || q > limits.Q_MAX) {
    const err = new Error('Invalid quantization step');
    err.status = 400;
    throw err;
  }
  const drawZoom = drawZoomFromQ(q);
  const screenWidth = typeof width === 'number' ? width * drawZoom : NaN;
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0
    || !Number.isFinite(screenWidth)
    || screenWidth < limits.STROKE_MIN_WIDTH || screenWidth > limits.STROKE_MAX_WIDTH) {
    const err = new Error('Invalid width');
    err.status = 400;
    throw err;
  }
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    const err = new Error('Invalid seed');
    err.status = 400;
    throw err;
  }
  if (typeof ox !== 'number' || !Number.isFinite(ox) || ox < limits.WORLD_MIN || ox > limits.WORLD_MAX
    || typeof oy !== 'number' || !Number.isFinite(oy) || oy < limits.WORLD_MIN || oy > limits.WORLD_MAX) {
    const err = new Error('Invalid origin');
    err.status = 400;
    throw err;
  }
  let ptsBytes;
  if (typeof pts === 'string') {
    if (pts.length > Math.ceil(limits.STROKE_MAX_BYTES / 3) * 4 + 4) {
      const err = new Error('Stroke payload too large');
      err.status = 413;
      throw err;
    }
    try {
      ptsBytes = fromBase64(pts);
    } catch (e) {
      e.status = 400;
      throw e;
    }
  } else if (pts instanceof Uint8Array) {
    ptsBytes = pts;
  } else {
    const err = new Error('Invalid pts');
    err.status = 400;
    throw err;
  }
  if (ptsBytes.byteLength > limits.STROKE_MAX_BYTES) {
    const err = new Error('Stroke payload too large');
    err.status = 413;
    throw err;
  }
  let decoded;
  try {
    decoded = decodePoints(ptsBytes, ox, oy, q, limits);
  } catch (e) {
    e.status = e.message === 'Stroke payload too large' ? 413 : 400;
    throw e;
  }

  const metrics = measurePoints(decoded, width, meta.reach);
  const bytes = ptsBytes.byteLength + (limits.STROKE_ROW_OVERHEAD_BYTES ?? CODEC_LIMITS.STROKE_ROW_OVERHEAD_BYTES);
  const ink = inkCost(metrics.length, width, limits.INK_BASE_COST ?? CODEC_LIMITS.INK_BASE_COST, q);

  return {
    brush: meta.id,
    color: color.toLowerCase(),
    opacity,
    width,
    seed,
    ox,
    oy,
    q,
    ptsBytes,
    ptsB64: typeof pts === 'string' ? pts : toBase64(ptsBytes),
    points: decoded,
    ...metrics,
    bytes,
    ink,
  };
}

// Ramer-Douglas-Peucker simplification in world coordinates.
function pointSegmentDistSq(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return (p.x - px) ** 2 + (p.y - py) ** 2;
}

export function simplifyPoints(pts, tolerance) {
  if (!Array.isArray(pts) || pts.length <= 2 || !(tolerance > 0)) return pts ? pts.slice() : [];
  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    let maxDistSq = -1;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d = pointSegmentDistSq(pts[i], pts[start], pts[end]);
      if (d > maxDistSq) {
        maxDistSq = d;
        index = i;
      }
    }
    if (maxDistSq > tolSq && index !== -1) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}
