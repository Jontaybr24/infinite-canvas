// All strokes of one sheet in a few flat arrays (about 200 bytes a stroke, line included), in id order,
// and the writer that turns a selection of them into the wire format of public/shared/tile-bin.js.

import { TINY_TOLERANCE, VOLUME_TOLERANCE, reducePointBytes } from './stroke-lod.js';

const SEG_BITS = 16;
const SEG = 1 << SEG_BITS; // line data lives in 64 KB pieces, so growing never copies it
const FULL = 0;
const TINY = 1;
const VOLUME = 2;
const UNKNOWN = 0;
const NONE = 1;
const KNOWN = 2;

const COLUMNS = {
  ids: Int32Array, minx: Float32Array, maxx: Float32Array, miny: Float32Array, maxy: Float32Array,
  extent: Float32Array, width: Float32Array, q: Float32Array, ox: Float64Array, oy: Float64Array, time: Float64Array,
  seed: Uint32Array, rgb: Uint32Array, opacity: Uint8Array, brush: Uint8Array, luma: Uint8Array,
  flag: Uint8Array, removed: Uint8Array,
  off: Uint32Array, len: Uint16Array, // the line as it was drawn
  tinyState: Uint8Array, tinyOff: Uint32Array, tinyLen: Uint16Array,
  volumeState: Uint8Array, volumeOff: Uint32Array, volumeLen: Uint16Array,
  coverState: Uint8Array, coverZ: Float32Array, coverL: Float32Array,
  mark: Int32Array, pos: Int32Array, // scratch: which strokes a selection holds, and where
};
const NAMES = Object.keys(COLUMNS);

const brushNames = [];
const brushBytes = [];
const brushIndex = new Map();
const textEnc = new TextEncoder();

function brushOf(name) {
  let i = brushIndex.get(name);
  if (i === undefined) {
    i = brushNames.length;
    brushNames.push(name);
    brushBytes.push(textEnc.encode(name));
    brushIndex.set(name, i);
  }
  return i;
}

function rgbOf(hex) {
  const n = typeof hex === 'string' && hex.length === 7 && hex[0] === '#' ? Number.parseInt(hex.slice(1), 16) : NaN;
  return Number.isFinite(n) ? n : 0x18181b;
}

function lumaOf(rgb) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const y = 0.2126 * lin(((rgb >>> 16) & 255) / 255) + 0.7152 * lin(((rgb >>> 8) & 255) / 255) + 0.0722 * lin((rgb & 255) / 255);
  return Math.max(0, Math.min(255, Math.round(Math.cbrt(y) * 255)));
}

// Boxes round outwards, the same way SQLite's R*Tree does.
const down = (v) => { const f = Math.fround(v); return f > v ? Math.fround(v * (v < 0 ? 1 + 2 ** -23 : 1 - 2 ** -23)) : f; };
const up = (v) => { const f = Math.fround(v); return f < v ? Math.fround(v * (v < 0 ? 1 - 2 ** -23 : 1 + 2 ** -23)) : f; };

export function createPack(canvasId, capacity) {
  const cap = Math.max(64, capacity);
  const p = { canvasId, count: 0, rev: 0, n: 0, cap, minQ: Infinity, segs: [], segAt: SEG, stamp: 0 };
  for (const name of NAMES) p[name] = new COLUMNS[name](cap);
  return p;
}

// What a sheet takes up in memory, with about 20 bytes a stroke for its grid
const STROKE_BYTES = NAMES.reduce((n, name) => n + COLUMNS[name].BYTES_PER_ELEMENT, 20);
export const packBytes = (p) => p.cap * STROKE_BYTES + p.segs.length * SEG;

function grow(p) {
  p.cap = Math.ceil(p.cap * 1.5);
  for (const name of NAMES) {
    const next = new COLUMNS[name](p.cap);
    next.set(p[name]);
    p[name] = next;
  }
}

function keepBytes(p, bytes) {
  const len = bytes.length;
  if (p.segAt + len > SEG) {
    p.segs.push(new Uint8Array(SEG));
    p.segAt = 0;
  }
  const off = (p.segs.length - 1) * SEG + p.segAt;
  p.segs[p.segs.length - 1].set(bytes, p.segAt);
  p.segAt += len;
  return off;
}

// `r` is a row of the strokes table; `flag` its Safe Mode code. Returns its index.
export function pushStroke(p, r, box, flag, pts) {
  if (p.n === p.cap) grow(p);
  const i = p.n;
  p.ids[i] = r.id;
  p.minx[i] = down(box.minx); p.maxx[i] = up(box.maxx);
  p.miny[i] = down(box.miny); p.maxy[i] = up(box.maxy);
  p.extent[i] = r.extent;
  p.width[i] = r.width;
  p.q[i] = r.q;
  p.ox[i] = r.ox; p.oy[i] = r.oy;
  p.time[i] = r.created_at ?? 0;
  p.seed[i] = r.seed >>> 0;
  const rgb = rgbOf(r.color);
  p.rgb[i] = rgb;
  p.luma[i] = lumaOf(rgb);
  p.opacity[i] = Math.max(0, Math.min(255, Math.round((r.opacity ?? 1) * 255)));
  p.brush[i] = brushOf(r.brush || 'pen');
  p.flag[i] = flag;
  p.removed[i] = r.removed_at != null ? 1 : 0;
  p.off[i] = keepBytes(p, pts);
  p.len[i] = pts.length;
  if (p.q[i] < p.minQ) p.minQ = p.q[i];
  p.n = i + 1;
  return i;
}

export function findStroke(p, id) {
  let lo = 0;
  let hi = p.n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (p.ids[mid] === id) return mid;
    if (p.ids[mid] < id) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

const slice = (p, off, len) => p.segs[off >>> SEG_BITS]?.subarray(off & (SEG - 1), (off & (SEG - 1)) + len) ?? new Uint8Array(0);

function reduced(p, i, state, offs, lens, tolerance) {
  if (state[i] === UNKNOWN) {
    const small = reducePointBytes(slice(p, p.off[i], p.len[i]), tolerance);
    state[i] = small ? KNOWN : NONE;
    if (small) { offs[i] = keepBytes(p, small); lens[i] = small.length; }
  }
  return state[i] === KNOWN;
}

export const hasTiny = (p, i) => reduced(p, i, p.tinyState, p.tinyOff, p.tinyLen, TINY_TOLERANCE);
const hasVolume = (p, i) => reduced(p, i, p.volumeState, p.volumeOff, p.volumeLen, VOLUME_TOLERANCE);
export const tinyBytes = (p, i) => slice(p, p.tinyOff[i], p.tinyLen[i]);

// Same bytes as encodeBinaryTile() gives for the same strokes. `sel` holds indices in id order. Strokes
// smaller than `tinyBelow` go out in their reduced shape; `kinds` tells the caller which ones did.
export function encodePacked(p, sel, { rev, tinyBelow = 0, volume = false, cover = true, complete = false, echoes = null }) {
  const n = sel.length;
  const kinds = new Uint8Array(n);
  const brushSlot = new Int16Array(brushNames.length).fill(-1);
  const brushes = [];
  const colorSlot = new Map();
  const colorIdx = new Uint16Array(n);
  const { ids, ox, oy, time, rgb, brush, extent, width, seed, opacity, flag, q, coverState, coverZ, coverL } = p;
  const baseX = n > 0 ? ox[sel[0]] : 0;
  const baseY = n > 0 ? oy[sel[0]] : 0;
  let relOrigin = n > 0;
  let minT = Infinity, maxT = -Infinity;
  let bytes = 20;
  for (let k = 0; k < n; k++) {
    const i = sel[k];
    if (relOrigin && (Math.abs(ox[i] - baseX) > 16384 || Math.abs(oy[i] - baseY) > 16384)) relOrigin = false;
    if (time[i] < minT) minT = time[i];
    if (time[i] > maxT) maxT = time[i];
    if (brushSlot[brush[i]] < 0) {
      brushSlot[brush[i]] = brushes.length;
      brushes.push(brushBytes[brush[i]]);
      bytes += 1 + brushBytes[brush[i]].length;
    }
    let c = colorSlot.get(rgb[i]);
    if (c === undefined) { c = colorSlot.size; colorSlot.set(rgb[i], c); bytes += 3; }
    colorIdx[k] = c;
    if (extent[i] < tinyBelow && hasTiny(p, i)) { kinds[k] = TINY; bytes += p.tinyLen[i]; }
    else if (volume && hasVolume(p, i)) { kinds[k] = VOLUME; bytes += p.volumeLen[i]; }
    else bytes += p.len[i];
    if (cover && coverState[i] === KNOWN) bytes += 8;
  }
  if (n === 0) { minT = 0; maxT = 0; }
  const relTime = n > 0 && maxT - minT <= 0xFFFFFFFE;
  const wideColor = colorSlot.size > 255;
  bytes += n * (4 + 1 + (wideColor ? 2 : 1) + 2 + 4 + 4 + (relOrigin ? 8 : 16) + 4 + (relTime ? 4 : 8) + 2)
    + (relOrigin ? 16 : 0) + (relTime ? 8 : 0);
  const echoBytes = echoes && echoes.length > 0 ? textEnc.encode(JSON.stringify(echoes)) : null;
  if (echoBytes) bytes += echoBytes.length;

  const u8 = new Uint8Array(bytes);
  const dv = new DataView(u8.buffer);
  dv.setUint32(0, 0x49435442, true);
  u8[4] = 2;
  u8[5] = (complete ? 1 : 0) | (echoBytes ? 2 : 0) | (relOrigin ? 4 : 0) | (relTime ? 8 : 0) | 16 | (wideColor ? 0 : 32);
  dv.setUint16(6, brushes.length, true);
  dv.setUint16(8, colorSlot.size, true);
  dv.setUint32(10, n, true);
  dv.setUint32(14, rev >>> 0, true);
  dv.setUint16(18, echoBytes ? echoBytes.length : 0, true);
  let at = 20;
  if (relOrigin) { dv.setFloat64(at, baseX, true); dv.setFloat64(at + 8, baseY, true); at += 16; }
  if (relTime) { dv.setFloat64(at, minT, true); at += 8; }
  for (const b of brushes) { u8[at++] = b.length; u8.set(b, at); at += b.length; }
  for (const c of colorSlot.keys()) { u8[at++] = c >>> 16; u8[at++] = (c >>> 8) & 255; u8[at++] = c & 255; }
  if (echoBytes) { u8.set(echoBytes, at); at += echoBytes.length; }

  for (let k = 0; k < n; k++) {
    const i = sel[k];
    const covered = cover && coverState[i] === KNOWN;
    dv.setUint32(at, ids[i], true); at += 4;
    u8[at++] = brushSlot[brush[i]];
    if (wideColor) { dv.setUint16(at, colorIdx[k], true); at += 2; } else u8[at++] = colorIdx[k];
    u8[at++] = opacity[i];
    u8[at++] = flag[i] | (covered ? 4 : 0);
    dv.setFloat32(at, width[i], true);
    dv.setUint32(at + 4, seed[i], true); at += 8;
    if (relOrigin) {
      dv.setFloat32(at, ox[i] - baseX, true); dv.setFloat32(at + 4, oy[i] - baseY, true); at += 8;
    } else {
      dv.setFloat64(at, ox[i], true); dv.setFloat64(at + 8, oy[i], true); at += 16;
    }
    dv.setFloat32(at, q[i], true); at += 4;
    if (relTime) { dv.setUint32(at, time[i] - minT, true); at += 4; } else { dv.setFloat64(at, time[i], true); at += 8; }
    const kind = kinds[k];
    const len = kind === TINY ? p.tinyLen[i] : kind === VOLUME ? p.volumeLen[i] : p.len[i];
    const off = kind === TINY ? p.tinyOff[i] : kind === VOLUME ? p.volumeOff[i] : p.off[i];
    dv.setUint16(at, len, true); at += 2;
    if (covered) { dv.setFloat32(at, coverZ[i], true); dv.setFloat32(at + 4, coverL[i], true); at += 8; }
    const seg = p.segs[off >>> SEG_BITS];
    const from = off & (SEG - 1);
    if (len > 96) u8.set(seg.subarray(from, from + len), at);
    else for (let b = 0; b < len; b++) u8[at + b] = seg[from + b];
    at += len;
  }
  return { bytes: u8, kinds };
}

// Adds the table of tiles to an encoded stroke list: the counterpart of encodeDeduplicatedTileBatch().
export function encodeTiles(strokeBlock, tiles) {
  let size = 10 + strokeBlock.length;
  for (const t of tiles) {
    t.echoBytes = t.echoes.length > 0 ? textEnc.encode(JSON.stringify(t.echoes)) : null;
    size += 13 + (t.echoBytes ? t.echoBytes.length : 0) + t.list.length * 2;
  }
  const u8 = new Uint8Array(size);
  const dv = new DataView(u8.buffer);
  dv.setUint32(0, 0x49435642, true);
  dv.setUint16(4, tiles.length, true);
  dv.setUint32(6, strokeBlock.length, true);
  u8.set(strokeBlock, 10);
  let at = 10 + strokeBlock.length;
  for (const t of tiles) {
    dv.setInt32(at, t.x | 0, true);
    dv.setInt32(at + 4, t.y | 0, true);
    u8[at + 8] = t.complete ? 1 : 0;
    dv.setUint16(at + 9, t.echoBytes ? t.echoBytes.length : 0, true);
    dv.setUint16(at + 11, t.list.length, true);
    at += 13;
    if (t.echoBytes) { u8.set(t.echoBytes, at); at += t.echoBytes.length; }
    for (let j = 0; j < t.list.length; j++) { dv.setUint16(at, t.list[j], true); at += 2; }
  }
  return u8;
}
