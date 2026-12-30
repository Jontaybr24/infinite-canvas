// Zero-dependency binary wire codec v2 for high-speed tile & 3D face-overview streaming.
// Packs strokes with raw Uint8Array ptsBytes (zero Base64, zero JSON), interned brush/color tables,
// and relative Float32 origin + Uint32 ms-delta timestamps (~30% smaller than fixed Float64 records).

const MAGIC = 0x49435442; // 'ICTB'
const VERSION = 2;
const BATCH_MAGIC = 0x49434642; // 'ICFB'
const VBATCH_MAGIC = 0x49435642; // 'ICVB' (deduplicated viewport tile batch)
const textEnc = new TextEncoder();
const textDec = new TextDecoder();

const BRUSH_BYTES_CACHE = new Map();
const COLOR_RGB_CACHE = new Map();

function brushToBytes(name) {
  const key = name || 'pen';
  let b = BRUSH_BYTES_CACHE.get(key);
  if (!b) {
    b = textEnc.encode(key);
    BRUSH_BYTES_CACHE.set(key, b);
  }
  return b;
}

function hexToRgbBytes(hex) {
  let rgb = COLOR_RGB_CACHE.get(hex);
  if (rgb) return rgb;
  if (typeof hex === 'string' && hex.length === 7 && hex[0] === '#') {
    const n = Number.parseInt(hex.slice(1), 16);
    if (Number.isFinite(n)) {
      rgb = [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
      if (COLOR_RGB_CACHE.size > 1024) COLOR_RGB_CACHE.clear();
      COLOR_RGB_CACHE.set(hex, rgb);
      return rgb;
    }
  }
  return [24, 24, 27];
}

function rgbBytesToHex(r, g, b) {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export function encodeBinaryTile(tile) {
  const strokes = tile.strokes || [];
  const n = strokes.length;
  const brushes = [];
  const brushMap = new Map();
  const colors = [];
  const colorMap = new Map();

  let brushBytesTotal = 0;
  let ptsBytesTotal = 0;
  let coverCount = 0;
  const brushIdxs = new Uint16Array(n);
  const colorIdxs = new Uint16Array(n);
  const ptsBufs = new Array(n);

  let baseOx = n > 0 ? strokes[0].ox : 0;
  let baseOy = n > 0 ? strokes[0].oy : 0;
  let minT = Infinity;
  let maxT = -Infinity;
  let relOriginOk = n > 0;

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    if (relOriginOk && (Math.abs(s.ox - baseOx) > 16384 || Math.abs(s.oy - baseOy) > 16384)) {
      relOriginOk = false;
    }
    const t = s.t ?? 0;
    if (t < minT) minT = t;
    if (t > maxT) maxT = t;

    let bi = brushMap.get(s.brush);
    if (bi === undefined) {
      bi = brushes.length;
      brushMap.set(s.brush, bi);
      const bBytes = brushToBytes(s.brush);
      brushes.push(bBytes);
      brushBytesTotal += 1 + bBytes.length;
    }
    brushIdxs[i] = bi;

    let ci = colorMap.get(s.color);
    if (ci === undefined) {
      ci = colors.length;
      colorMap.set(s.color, ci);
      colors.push(hexToRgbBytes(s.color));
    }
    colorIdxs[i] = ci;

    let pb = s.ptsBytes;
    if (!(pb instanceof Uint8Array)) {
      pb = typeof Buffer !== 'undefined' && typeof s.pts === 'string'
        ? Buffer.from(s.pts, 'base64')
        : new Uint8Array(0);
    }
    ptsBufs[i] = pb;
    ptsBytesTotal += pb.length;
    if (s.cover) coverCount++;
  }

  if (n === 0) { minT = 0; maxT = 0; }
  const relTimeOk = n > 0 && Number.isFinite(minT) && Number.isFinite(maxT) && (maxT - minT) <= 0xFFFFFFFE;
  const u8Brush = brushes.length <= 255;
  const u8Color = colors.length <= 255;
  const perStrokeFixed = 4 + (u8Brush ? 1 : 2) + (u8Color ? 1 : 2) + 2 + 4 + 4
    + (relOriginOk ? 8 : 16) + 4 + (relTimeOk ? 4 : 8) + 2;
  const baseHeaderExtra = (relOriginOk ? 16 : 0) + (relTimeOk ? 8 : 0);

  const echoes = tile.echoes && tile.echoes.length > 0 ? textEnc.encode(JSON.stringify(tile.echoes)) : null;
  const echoLen = echoes ? echoes.length : 0;
  const totalBytes = 20 + baseHeaderExtra + brushBytesTotal + colors.length * 3
    + echoLen + n * perStrokeFixed + coverCount * 8 + ptsBytesTotal;

  const u8 = new Uint8Array(totalBytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;

  const flags = (tile.complete ? 1 : 0)
    | (echoLen > 0 ? 2 : 0)
    | (relOriginOk ? 4 : 0)
    | (relTimeOk ? 8 : 0)
    | (u8Brush ? 16 : 0)
    | (u8Color ? 32 : 0);

  dv.setUint32(off, MAGIC, true); off += 4;
  u8[off++] = VERSION;
  u8[off++] = flags;
  dv.setUint16(off, brushes.length, true); off += 2;
  dv.setUint16(off, colors.length, true); off += 2;
  dv.setUint32(off, n, true); off += 4;
  dv.setUint32(off, tile.rev >>> 0, true); off += 4;
  dv.setUint16(off, echoLen, true); off += 2;

  if (relOriginOk) {
    dv.setFloat64(off, baseOx, true); off += 8;
    dv.setFloat64(off, baseOy, true); off += 8;
  }
  if (relTimeOk) {
    dv.setFloat64(off, minT, true); off += 8;
  }

  for (let i = 0; i < brushes.length; i++) {
    const b = brushes[i];
    u8[off++] = b.length;
    u8.set(b, off);
    off += b.length;
  }
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i];
    u8[off++] = c[0];
    u8[off++] = c[1];
    u8[off++] = c[2];
  }
  if (echoes) {
    u8.set(echoes, off);
    off += echoLen;
  }

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    const pb = ptsBufs[i];
    const hasCover = Boolean(s.cover);
    dv.setUint32(off, s.id >>> 0, true); off += 4;
    if (u8Brush) { u8[off++] = brushIdxs[i]; } else { dv.setUint16(off, brushIdxs[i], true); off += 2; }
    if (u8Color) { u8[off++] = colorIdxs[i]; } else { dv.setUint16(off, colorIdxs[i], true); off += 2; }
    u8[off++] = Math.max(0, Math.min(255, Math.round((s.opacity ?? 1) * 255)));
    u8[off++] = ((s.f || 0) & 3) | (hasCover ? 4 : 0);
    dv.setFloat32(off, s.width, true); off += 4;
    dv.setUint32(off, s.seed >>> 0, true); off += 4;
    if (relOriginOk) {
      dv.setFloat32(off, s.ox - baseOx, true); off += 4;
      dv.setFloat32(off, s.oy - baseOy, true); off += 4;
    } else {
      dv.setFloat64(off, s.ox, true); off += 8;
      dv.setFloat64(off, s.oy, true); off += 8;
    }
    dv.setFloat32(off, s.q, true); off += 4;
    if (relTimeOk) {
      dv.setUint32(off, Math.max(0, Math.round((s.t ?? minT) - minT)) >>> 0, true); off += 4;
    } else {
      dv.setFloat64(off, s.t ?? 0, true); off += 8;
    }
    dv.setUint16(off, pb.length, true); off += 2;
    if (hasCover) {
      dv.setFloat32(off, s.cover.fineZ ?? 0, true); off += 4;
      dv.setFloat32(off, s.cover.fineL ?? 0.5, true); off += 4;
    }
    u8.set(pb, off);
    off += pb.length;
  }

  return u8;
}

export function decodeBinaryTile(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  const magic = dv.getUint32(off, true); off += 4;
  if (magic !== MAGIC) throw new Error('Invalid binary tile header');
  const ver = u8[off++];
  if (ver !== VERSION) throw new Error('Unsupported binary tile version');
  const flags = u8[off++];
  const complete = Boolean(flags & 1);
  const relOrigin = Boolean(flags & 4);
  const relTime = Boolean(flags & 8);
  const u8Brush = Boolean(flags & 16);
  const u8Color = Boolean(flags & 32);
  const brushCount = dv.getUint16(off, true); off += 2;
  const colorCount = dv.getUint16(off, true); off += 2;
  const strokeCount = dv.getUint32(off, true); off += 4;
  const rev = dv.getUint32(off, true); off += 4;
  const echoLen = dv.getUint16(off, true); off += 2;

  let baseOx = 0, baseOy = 0, baseT = 0;
  if (relOrigin) {
    baseOx = dv.getFloat64(off, true); off += 8;
    baseOy = dv.getFloat64(off, true); off += 8;
  }
  if (relTime) {
    baseT = dv.getFloat64(off, true); off += 8;
  }

  const brushes = new Array(brushCount);
  for (let i = 0; i < brushCount; i++) {
    const bl = u8[off++];
    brushes[i] = textDec.decode(u8.subarray(off, off + bl));
    off += bl;
  }
  const colors = new Array(colorCount);
  for (let i = 0; i < colorCount; i++) {
    colors[i] = rgbBytesToHex(u8[off], u8[off + 1], u8[off + 2]);
    off += 3;
  }
  let echoes = [];
  if (echoLen > 0) {
    echoes = JSON.parse(textDec.decode(u8.subarray(off, off + echoLen)));
    off += echoLen;
  }

  const strokes = new Array(strokeCount);
  for (let i = 0; i < strokeCount; i++) {
    const id = dv.getUint32(off, true); off += 4;
    const bi = u8Brush ? u8[off++] : (dv.getUint16(off, true) + ((off += 2) * 0));
    const ci = u8Color ? u8[off++] : (dv.getUint16(off, true) + ((off += 2) * 0));
    const opacity = u8[off++] / 255;
    const fByte = u8[off++];
    const f = fByte & 3;
    const hasCover = Boolean(fByte & 4);
    const width = dv.getFloat32(off, true); off += 4;
    const seed = dv.getUint32(off, true); off += 4;
    let ox, oy;
    if (relOrigin) {
      ox = baseOx + dv.getFloat32(off, true); off += 4;
      oy = baseOy + dv.getFloat32(off, true); off += 4;
    } else {
      ox = dv.getFloat64(off, true); off += 8;
      oy = dv.getFloat64(off, true); off += 8;
    }
    const q = dv.getFloat32(off, true); off += 4;
    const t = relTime ? (baseT + dv.getUint32(off, true) + ((off += 4) * 0)) : (dv.getFloat64(off, true) + ((off += 8) * 0));
    const ptsLen = dv.getUint16(off, true); off += 2;
    let cover = null;
    if (hasCover) {
      const fineZ = dv.getFloat32(off, true); off += 4;
      const fineL = dv.getFloat32(off, true); off += 4;
      cover = { fineZ, fineL };
    }
    const ptsBytes = u8.subarray(off, off + ptsLen);
    off += ptsLen;

    const obj = {
      id,
      seq: id,
      brush: brushes[bi] || 'pen',
      color: colors[ci] || '#18181b',
      opacity,
      width,
      seed,
      ox,
      oy,
      q,
      t,
      ptsBytes,
    };
    if (f) obj.f = f;
    if (cover) obj.cover = cover;
    strokes[i] = obj;
  }

  return { rev, strokes, echoes, complete };
}

export function encodeBinaryBatch(entries) {
  let total = 6;
  for (let i = 0; i < entries.length; i++) total += 8 + entries[i].buf.length;
  const u8 = new Uint8Array(total);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  dv.setUint32(off, BATCH_MAGIC, true); off += 4;
  dv.setUint16(off, entries.length, true); off += 2;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    dv.setUint32(off, e.key >>> 0, true); off += 4;
    dv.setUint32(off, e.buf.length >>> 0, true); off += 4;
    u8.set(e.buf, off);
    off += e.buf.length;
  }
  return u8;
}

export function decodeBinaryBatch(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  if (dv.getUint32(off, true) !== BATCH_MAGIC) throw new Error('Invalid binary batch header');
  off += 4;
  const count = dv.getUint16(off, true); off += 2;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const key = dv.getUint32(off, true); off += 4;
    const len = dv.getUint32(off, true); off += 4;
    out[i] = { key, tile: decodeBinaryTile(u8.subarray(off, off + len)) };
    off += len;
  }
  return out;
}

// Encodes multiple viewport tiles sharing ONE deduplicated binary stroke table (~3.5x smaller wire).
export function encodeDeduplicatedTileBatch({ rev, strokes, tiles }) {
  const strokeBlock = encodeBinaryTile({ rev, strokes, echoes: [], complete: false });
  const tileMeta = new Array(tiles.length);
  let tailBytes = 0;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const echoBytes = t.echoes && t.echoes.length > 0 ? textEnc.encode(JSON.stringify(t.echoes)) : null;
    const echoLen = echoBytes ? echoBytes.length : 0;
    const idxs = t.indices || [];
    tileMeta[i] = { x: t.x, y: t.y, complete: Boolean(t.complete), echoBytes, echoLen, idxs };
    tailBytes += 13 + echoLen + idxs.length * 2;
  }

  const u8 = new Uint8Array(10 + strokeBlock.length + tailBytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  dv.setUint32(off, VBATCH_MAGIC, true); off += 4;
  dv.setUint16(off, tiles.length, true); off += 2;
  dv.setUint32(off, strokeBlock.length, true); off += 4;
  u8.set(strokeBlock, off);
  off += strokeBlock.length;

  for (let i = 0; i < tileMeta.length; i++) {
    const tm = tileMeta[i];
    dv.setInt32(off, tm.x | 0, true); off += 4;
    dv.setInt32(off, tm.y | 0, true); off += 4;
    u8[off++] = tm.complete ? 1 : 0;
    dv.setUint16(off, tm.echoLen, true); off += 2;
    dv.setUint16(off, tm.idxs.length, true); off += 2;
    if (tm.echoBytes) {
      u8.set(tm.echoBytes, off);
      off += tm.echoLen;
    }
    for (let j = 0; j < tm.idxs.length; j++) {
      dv.setUint16(off, tm.idxs[j], true); off += 2;
    }
  }
  return u8;
}

export function decodeDeduplicatedTileBatch(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 0;
  if (dv.getUint32(off, true) !== VBATCH_MAGIC) throw new Error('Invalid viewport tile batch header');
  off += 4;
  const tileCount = dv.getUint16(off, true); off += 2;
  const blockLen = dv.getUint32(off, true); off += 4;
  const base = decodeBinaryTile(u8.subarray(off, off + blockLen));
  off += blockLen;

  const sharedStrokes = base.strokes;
  const out = new Array(tileCount);
  for (let i = 0; i < tileCount; i++) {
    const x = dv.getInt32(off, true); off += 4;
    const y = dv.getInt32(off, true); off += 4;
    const complete = Boolean(u8[off++]);
    const echoLen = dv.getUint16(off, true); off += 2;
    const idxCount = dv.getUint16(off, true); off += 2;
    let echoes = [];
    if (echoLen > 0) {
      echoes = JSON.parse(textDec.decode(u8.subarray(off, off + echoLen)));
      off += echoLen;
    }
    const strokes = new Array(idxCount);
    for (let j = 0; j < idxCount; j++) {
      strokes[j] = sharedStrokes[dv.getUint16(off, true)];
      off += 2;
    }
    out[i] = { x, y, tile: { rev: base.rev, strokes, echoes, complete } };
  }
  return out;
}
