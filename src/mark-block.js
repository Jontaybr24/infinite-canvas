// Packs a few hundred old marks of one sheet into one small block: column by column, then Brotli.
// What can be worked out again (box, extent, ink) is left out. Marks are made lean first (lean.js).

import zlib from 'node:zlib';
import { BRUSH_META, BRUSH_META_MAP } from '../public/shared/brushes/meta.js';
import { decodePoints, inkCost, measurePoints } from '../public/shared/codec.js';
import { leanMark, originGrid, stepWidth, stepZoom, widthStep, zoomStep } from '../public/shared/lean.js';

const VERSION = 1;
const QUALITY = 11;
// Brushes without chance in them: their seed changes nothing (public/shared/brushes)
const SEEDLESS = new Set(['pen', 'fineliner', 'marker', 'highlighter', 'dashed', 'dotted', 'calligraphy', 'ribbon', 'neon']);
// Stored in blocks by number: never change the order, only add at the end
const BRUSHES = ['pen', 'fineliner', 'marker', 'highlighter', 'dashed', 'dotted', 'ink-brush', 'calligraphy', 'quill',
  'ribbon', 'pencil', 'crayon', 'chalk', 'charcoal', 'dry-bristle', 'watercolor', 'wet-ink', 'splatter', 'spray',
  'neon', 'stipple', 'stars'];
if (BRUSH_META.some((b) => !BRUSHES.includes(b.id))) throw new Error('A brush has no number in mark-block.js');
const COLUMNS = ['id', 'time', 'who', 'brush', 'color', 'opacity', 'width', 'zoom', 'seed', 'ox', 'oy', 'count', 'x', 'y', 'p'];

class Writer {
  constructor() { this.buf = Buffer.allocUnsafe(256); this.n = 0; }

  byte(b) {
    if (this.n === this.buf.length) this.buf = Buffer.concat([this.buf], this.n * 2);
    this.buf[this.n++] = b;
  }

  int(v) { // whole numbers up to 2^52, small ones in one byte
    let u = v >= 0 ? v * 2 : -v * 2 - 1;
    while (u > 127) { this.byte((u % 128) | 128); u = Math.floor(u / 128); }
    this.byte(u);
  }

  done() { return this.buf.subarray(0, this.n); }
}

class Reader {
  constructor(buf) { this.buf = buf; this.at = 0; }

  byte() {
    if (this.at >= this.buf.length) throw new Error('Damaged block');
    return this.buf[this.at++];
  }

  int() {
    let b = this.byte();
    let u = b & 127;
    for (let f = 128; b > 127; f *= 128) { b = this.byte(); u += (b & 127) * f; }
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }
}

// The varints of a mark's points: always steps of two, only the first pressure is a place of its own
const readSteps = (pts) => {
  const r = new Reader(pts);
  const out = [];
  while (r.at < pts.length) out.push(r.int());
  return out;
};

export function canPack(row) {
  try {
    return BRUSHES.includes(row.brush) && decodePoints(row.pts, row.ox, row.oy, row.q).length > 0 && row.width > 0;
  } catch { return false; }
}

function columnsOf(rows) {
  const col = Object.fromEntries(COLUMNS.map((c) => [c, new Writer()]));
  const people = new Map();
  const colors = new Map();
  let id = 0;
  let time = 0;
  let zoom = 0;
  let ox = 0;
  let oy = 0;
  for (const row of rows) {
    const m = leanMark({ ...row, points: decodePoints(row.pts, row.ox, row.oy, row.q) });
    col.id.int(row.id - id);
    id = row.id;
    col.time.int(row.created_at - time);
    time = row.created_at;
    const who = JSON.stringify([row.session_id, row.ip_key, row.painter_key ?? null, row.user_id ?? null, row.author_name ?? null]);
    if (!people.has(who)) people.set(who, people.size);
    col.who.int(people.get(who));
    const brush = BRUSHES.indexOf(row.brush);
    if (brush < 0) throw new Error(`Unknown brush ${row.brush}`);
    col.brush.byte(brush);
    if (!colors.has(row.color)) colors.set(row.color, colors.size);
    col.color.int(colors.get(row.color));
    col.opacity.byte(Math.round(m.opacity * 100));
    col.width.int(widthStep(m.width, m.q));
    const z = zoomStep(m.q);
    col.zoom.int(z - zoom);
    zoom = z;
    if (!SEEDLESS.has(row.brush)) for (let s = 0; s < 32; s += 8) col.seed.byte((row.seed >>> s) & 255);
    const grid = originGrid(m.q);
    col.ox.int(Math.round(m.ox / grid) - Math.round(ox / grid));
    col.oy.int(Math.round(m.oy / grid) - Math.round(oy / grid));
    ox = m.ox;
    oy = m.oy;
    const steps = readSteps(m.pts);
    const n = steps.length / 3;
    col.count.int(n);
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        col.x.int(steps[i * 3] / 2);
        col.y.int(steps[i * 3 + 1] / 2);
      }
      col.p.int(steps[i * 3 + 2]);
    }
  }
  const parts = COLUMNS.map((c) => col[c].done());
  const head = Buffer.from(JSON.stringify({
    n: rows.length, sizes: parts.map((p) => p.length), people: [...people.keys()].map((p) => JSON.parse(p)), colors: [...colors.keys()],
  }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const raw = Buffer.concat([size, head, ...parts]);
  return raw;
}

const options = (raw) => ({ params: {
  [zlib.constants.BROTLI_PARAM_QUALITY]: QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
} });
const asBlock = (packed) => Buffer.concat([Buffer.from([VERSION]), packed]);

export function packMarks(rows) {
  const raw = columnsOf(rows);
  return asBlock(zlib.brotliCompressSync(raw, options(raw)));
}

// The same with the slow part (90 ms) in another thread, while the site goes on
export function packMarksAside(rows) {
  const raw = columnsOf(rows);
  return new Promise((resolve, reject) => {
    zlib.brotliCompress(raw, options(raw), (err, packed) => { if (err) reject(err); else resolve(asBlock(packed)); });
  });
}

export function unpackMarks(block) {
  if (block[0] !== VERSION) throw new Error(`Unknown block version ${block[0]}`);
  const raw = zlib.brotliDecompressSync(block.subarray(1));
  const start = 4 + raw.readUInt32LE(0);
  const { n, sizes, people, colors } = JSON.parse(raw.toString('utf8', 4, start));
  const col = {};
  let at = start;
  COLUMNS.forEach((c, i) => { col[c] = new Reader(raw.subarray(at, at += sizes[i])); });
  const rows = [];
  let id = 0;
  let time = 0;
  let zoom = 0;
  let ox = 0;
  let oy = 0;
  for (let k = 0; k < n; k++) {
    id += col.id.int();
    time += col.time.int();
    const [session, ip, painter, user, author] = people[col.who.int()];
    const brush = BRUSHES[col.brush.byte()];
    const color = colors[col.color.int()];
    const opacity = col.opacity.byte() / 100;
    const wide = col.width.int();
    zoom += col.zoom.int();
    const q = stepZoom(zoom);
    const width = stepWidth(wide, q);
    let seed = 0;
    if (!SEEDLESS.has(brush)) for (let s = 0; s < 32; s += 8) seed = (seed | (col.seed.byte() << s)) >>> 0;
    const grid = originGrid(q);
    ox = (Math.round(ox / grid) + col.ox.int()) * grid;
    oy = (Math.round(oy / grid) + col.oy.int()) * grid;
    const pts = new Writer();
    const points = [];
    const count = col.count.int();
    let x = 0;
    let y = 0;
    let p = 0;
    for (let i = 0; i < count; i++) {
      const dx = i > 0 ? col.x.int() * 2 : 0;
      const dy = i > 0 ? col.y.int() * 2 : 0;
      const dp = col.p.int();
      pts.int(dx);
      pts.int(dy);
      pts.int(dp);
      points.push({ x: ox + (x += dx) * q, y: oy + (y += dy) * q, p: (p += dp) / 255 });
    }
    const { length, ...box } = measurePoints(points, width, BRUSH_META_MAP[brush].reach);
    const bytes = Buffer.from(pts.done());
    rows.push({
      id, session_id: session, ip_key: ip, painter_key: painter, user_id: user, author_name: author,
      brush, color, opacity, width, seed, ox, oy, q, pts: bytes, created_at: time,
      ...box, bytes: bytes.length + 48, ink: inkCost(length, width, undefined, q),
      removed_at: null, removed_by: null, flag: null, flag_reason: null, flag_score: null, flag_override: null,
    });
  }
  return rows;
}
