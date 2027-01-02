// Old marks live in blocks (mark-block.js), all others as rows of `strokes`: new, removed, hidden, 3D and
// reported ones. Whoever reads marks asks here and gets both; whoever changes one calls takeOut first.

import { createBlockCache } from './block-cache.js';
import { canPack, packMarks, peopleIn, unpackMarks } from './mark-block.js';

export const BLOCK_MARKS = 512;
const LINE_BYTES = 160; // a line of mark_blocks and its indexes, without its texts

export const BLOCKS_SQL = `
CREATE TABLE IF NOT EXISTS mark_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, -- unpacked blocks are remembered by it
  canvas_id INTEGER NOT NULL REFERENCES canvases(id),
  first_id INTEGER NOT NULL,
  last_id INTEGER NOT NULL,
  n INTEGER NOT NULL,           -- marks that are still in it
  bytes INTEGER NOT NULL,       -- what they take up, with their share of everything around them
  minx REAL NOT NULL, maxx REAL NOT NULL, miny REAL NOT NULL, maxy REAL NOT NULL,
  min_q REAL NOT NULL, max_q REAL NOT NULL,
  min_at INTEGER NOT NULL, max_at INTEGER NOT NULL,
  people TEXT NOT NULL,         -- ',4,17,': sessions and painters in it
  sums TEXT NOT NULL,           -- for the statistics: [[brush, painter, session, marks, ink, first, last], ...]
  gone BLOB,                    -- one bit per mark that was taken out
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_blocks_sheet ON mark_blocks(canvas_id, last_id, first_id);
CREATE INDEX IF NOT EXISTS idx_blocks_ids ON mark_blocks(last_id, first_id);
`;

const COLUMNS = ['id', 'canvas_id', 'session_id', 'ip_key', 'painter_key', 'user_id', 'author_name', 'brush', 'color',
  'opacity', 'width', 'seed', 'ox', 'oy', 'q', 'pts', 'extent', 'bytes', 'ink', 'created_at'];
const META = 'id, canvas_id, first_id, last_id, n, bytes, max_q, min_at, max_at, sums, gone';
const isGone = (gone, i) => gone !== null && (gone[i >> 3] & (1 << (i & 7))) !== 0;

// Marks added up by brush, painter and session
export function sumsOf(rows) {
  const groups = new Map();
  for (const r of rows) {
    const painter = r.painter_key ?? r.session_id;
    const key = `${r.brush} ${painter} ${r.session_id}`;
    const g = groups.get(key);
    if (!g) groups.set(key, [r.brush, painter, r.session_id, 1, r.ink, r.created_at, r.created_at]);
    else {
      g[3] += 1;
      g[4] += r.ink;
      g[5] = Math.min(g[5], r.created_at);
      g[6] = Math.max(g[6], r.created_at);
    }
  }
  return [...groups.values()];
}

const caches = new WeakMap(); // database -> store

export function marksOf(db) {
  let store = caches.get(db);
  if (!store) caches.set(db, store = createStore(db));
  return store;
}

function createStore(db) {
  const cache = createBlockCache(db);
  const { open } = cache;
  const known = new Map();
  const drewIn = new Map(); // block id -> who drew in it; a block never changes, only marks go
  const sql = (text) => { // each statement is prepared when it is first needed
    let s = known.get(text);
    if (!s) known.set(text, s = db.prepare(text));
    return s;
  };
  const HOT = 'SELECT s.*, rt.minx, rt.maxx, rt.miny, rt.maxy FROM strokes s JOIN strokes_rt rt ON rt.id = s.id';

  function* inside(meta) {
    const rows = open(meta);
    for (let i = 0; i < rows.length; i++) if (!isGone(meta.gone, i)) yield rows[i];
  }

  function* insideBox(meta, box) {
    for (const i of cache.touching(meta, box)) if (!isGone(meta.gone, i)) yield open(meta)[i];
  }

  // Blocks that may hold one of the ids (rising numbers), each with the marks found: [{ meta, found: [place] }]
  function find(ids) {
    const out = [];
    if (ids.length === 0) return out;
    const metas = sql(`SELECT ${META} FROM mark_blocks WHERE last_id >= ? AND first_id <= ?`).all(ids[0], ids[ids.length - 1]);
    for (const meta of metas) {
      const found = ids.filter((id) => id >= meta.first_id && id <= meta.last_id)
        .map((id) => cache.placeOf(meta, id)).filter((i) => i >= 0 && !isGone(meta.gone, i));
      if (found.length > 0) out.push({ meta, found });
    }
    return out;
  }

  // May a block hold marks of this account, or some without one by this painter?
  function mayHold(meta, { userId = null, painter = null }) {
    let who = drewIn.get(meta.id);
    if (!who) {
      const block = sql('SELECT data FROM mark_blocks WHERE id = ?').get(meta.id);
      if (!block) return false; // all of its marks were taken out meanwhile
      who = new Set(peopleIn(block.data).map(([, , key, user]) => (user === null ? `p${key}` : `u${user}`)));
      drewIn.set(meta.id, who);
    }
    return (userId !== null && who.has(`u${userId}`)) || (painter !== null && who.has(`p${painter}`));
  }

  const rising = (ids) => [...new Set(ids)].map(Number).sort((a, b) => a - b);

  function hotByIds(ids) {
    const rows = [];
    for (let at = 0; at < ids.length; at += 500) {
      const part = ids.slice(at, at + 500);
      const marks = part.length === 1 ? '?' : 'SELECT value FROM json_each(?)';
      rows.push(...sql(`${HOT.replace('JOIN', 'LEFT JOIN')} WHERE s.id IN (${marks})`).all(part.length === 1 ? part[0] : JSON.stringify(part)));
    }
    return rows;
  }

  // Rows with their box, in the order asked for; unknown ids are left out
  function byIds(ids) {
    const byId = new Map(hotByIds(rising(ids)).map((r) => [r.id, r]));
    for (const { meta, found } of find(rising(ids).filter((id) => !byId.has(id)))) {
      const rows = open(meta);
      for (const i of found) byId.set(rows[i].id, rows[i]);
    }
    return ids.map((id) => byId.get(Number(id))).filter(Boolean);
  }

  // The newest marks that touch a box, drawn between two zooms
  function inBox(canvasId, box, { qMin = 0, qMax = Infinity, limit = Infinity, removed = false } = {}) {
    const top = Number.isFinite(limit) ? limit : -1;
    const maxQ = Number.isFinite(qMax) ? qMax : 1e300;
    const at = [box.minx, box.maxx, box.miny, box.maxy];
    const rows = sql(`${HOT} WHERE rt.canvas_id = ? AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ?
      ${removed ? '' : 'AND s.removed_at IS NULL'} AND s.q >= ? AND s.q <= ? ORDER BY s.id DESC LIMIT ?`)
      .all(canvasId, ...at, qMin, maxQ, top);
    const metas = sql(`SELECT ${META} FROM mark_blocks WHERE canvas_id = ? AND maxx >= ? AND minx <= ? AND maxy >= ? AND miny <= ?
      AND max_q >= ? AND min_q <= ? ORDER BY last_id DESC`).all(canvasId, ...at, qMin, maxQ);
    for (const meta of metas) {
      if (rows.length >= limit) {
        rows.sort((a, b) => b.id - a.id);
        rows.length = limit;
        if (meta.last_id < rows[limit - 1].id) break;
      }
      for (const r of insideBox(meta, box)) if (r.q >= qMin && r.q <= maxQ) rows.push(r);
    }
    rows.sort((a, b) => b.id - a.id);
    if (rows.length > limit) rows.length = limit;
    return rows;
  }

  const metasIn = (canvasId, box) => sql(`SELECT ${META} FROM mark_blocks
    WHERE canvas_id = ? AND maxx >= ? AND minx <= ? AND maxy >= ? AND miny <= ? ORDER BY last_id DESC`)
    .all(canvasId, box.minx, box.maxx, box.miny, box.maxy);

  // The same marks one by one and in no order, for those who often stop at the first
  function* near(canvasId, box) {
    yield* sql(`${HOT} WHERE rt.canvas_id = ? AND rt.maxx >= ? AND rt.minx <= ? AND rt.maxy >= ? AND rt.miny <= ? AND s.removed_at IS NULL`)
      .iterate(canvasId, box.minx, box.maxx, box.miny, box.maxy);
    for (const meta of metasIn(canvasId, box)) yield* insideBox(meta, box);
  }

  // Reads the blocks at a place that are not known yet, one per step, so that `near` is quick afterwards
  function* warm(canvasId, box) {
    for (const meta of metasIn(canvasId, box)) if (!cache.knows(meta)) { open(meta); yield; }
  }

  // The next marks of a sheet by id, at least one and about `limit`; an empty list is the end. With removed ones.
  function after(canvasId, id, limit = 2000) {
    const next = sql(`SELECT ${META} FROM mark_blocks WHERE canvas_id = ? AND last_id > ? ORDER BY first_id LIMIT 1`).get(canvasId, id);
    const hot = sql(`${HOT} WHERE s.canvas_id = ? AND s.id > ? AND s.id <= ? ORDER BY s.id LIMIT ?`);
    if (!next) return hot.all(canvasId, id, Number.MAX_SAFE_INTEGER, limit);
    const rows = hot.all(canvasId, id, next.last_id, limit);
    const end = rows.length === limit ? rows[limit - 1].id : next.last_id;
    const metas = sql(`SELECT ${META} FROM mark_blocks WHERE canvas_id = ? AND last_id > ? AND first_id <= ?`).all(canvasId, id, end);
    for (const meta of metas) for (const r of inside(meta)) if (r.id > id && r.id <= end) rows.push(r);
    if (rows.length === 0) return after(canvasId, end, limit); // all of them were taken out
    return rows.sort((a, b) => a.id - b.id);
  }

  function* each(canvasId, id = 0) {
    for (;;) {
      const rows = after(canvasId, id);
      if (rows.length === 0) return;
      yield* rows;
      id = rows[rows.length - 1].id;
    }
  }

  // Exactly like SELECT ... WHERE id > ? ORDER BY id LIMIT ?
  function chunk(canvasId, id, limit, { removed = false } = {}) {
    const out = [];
    for (let rows = after(canvasId, id, limit); rows.length > 0; rows = after(canvasId, rows[rows.length - 1].id, limit)) {
      for (const r of rows) {
        if (removed || r.removed_at == null) out.push(r);
        if (out.length === limit) return out;
      }
    }
    return out;
  }

  // Blocks that may hold marks of these sheets, this person and this time
  function blocks({ sheets = null, person = null, from = null, to = null } = {}) {
    return sql(`SELECT ${META} FROM mark_blocks
      WHERE (:sheets IS NULL OR canvas_id IN (SELECT value FROM json_each(:sheets)))
        AND (:person IS NULL OR instr(people, :person) > 0)
        AND (:from IS NULL OR max_at >= :from) AND (:to IS NULL OR min_at <= :to) ORDER BY first_id`)
      .all({ sheets: sheets && JSON.stringify(sheets), person: person === null ? null : `,${person},`, from, to });
  }

  // Their marks, without those in `strokes`
  function* packed(where = {}) {
    const { person = null, from = null, to = null } = where;
    for (const meta of blocks(where)) {
      for (const r of inside(meta)) {
        if (person !== null && r.session_id !== String(person) && r.painter_key !== String(person)) continue;
        if ((from === null || r.created_at >= from) && (to === null || r.created_at <= to)) yield r;
      }
    }
  }

  // A canvas counts what its marks really take up, so that changes when they move in or out of a block
  function count(canvasId, bytes) {
    sql('UPDATE canvases SET bytes = MAX(0, bytes + ?) WHERE id = ?').run(bytes, canvasId);
    sql('UPDATE canvases SET total_bytes = MAX(0, total_bytes + ?) WHERE id = (SELECT COALESCE(parent_id, id) FROM canvases WHERE id = ?)').run(bytes, canvasId);
  }

  // The same for strangers' marks in a space, which its owner does not pay for (spaces.js)
  const isGuest = (id) => sql('SELECT 1 FROM strokes_guest WHERE id = ?').get(id) !== undefined;
  function countGuests(canvasId, bytes) {
    if (bytes !== 0) sql('UPDATE spaces SET guest_bytes = MAX(0, guest_bytes + ?) WHERE home_id = (SELECT COALESCE(parent_id, id) FROM canvases WHERE id = ?)').run(Math.round(bytes), canvasId);
  }

  // Makes marks ordinary rows again, with their old ids. For a transaction that is about to change them.
  function takeOut(ids) {
    let moved = 0;
    const isRow = (id) => sql('SELECT 1 FROM strokes WHERE id = ?').get(id) !== undefined;
    for (const { meta, found } of find(rising(ids).filter((id) => !isRow(id)))) {
      const rows = open(meta);
      const gone = Buffer.alloc((rows.length + 7) >> 3);
      if (meta.gone) gone.set(meta.gone);
      for (const i of found) {
        const r = rows[i];
        sql(`INSERT INTO strokes (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`).run(...COLUMNS.map((c) => r[c]));
        sql('INSERT INTO strokes_rt (id, minx, maxx, miny, maxy, canvas_id) VALUES (?, ?, ?, ?, ?, ?)')
          .run(r.id, r.minx, r.maxx, r.miny, r.maxy, r.canvas_id);
        gone[i >> 3] |= 1 << (i & 7);
        moved++;
      }
      const share = Math.round(meta.bytes * found.length / meta.n);
      const guests = found.filter((i) => isGuest(rows[i].id));
      countGuests(meta.canvas_id, guests.reduce((sum, i) => sum + rows[i].bytes - share / found.length, 0));
      count(meta.canvas_id, found.reduce((sum, i) => sum + rows[i].bytes, -share));
      sql('UPDATE mark_blocks SET gone = ?, n = n - ?, bytes = bytes - ? WHERE id = ?').run(gone, found.length, share, meta.id);
      sql('DELETE FROM mark_blocks WHERE id = ? AND n <= 0').run(meta.id);
    }
    return moved;
  }

  const PLAIN = `s.removed_at IS NULL AND s.flag IS NULL AND s.flag_override IS NULL
    AND NOT EXISTS (SELECT 1 FROM strokes_space WHERE id = s.id) AND NOT EXISTS (SELECT 1 FROM strokes_dive WHERE id = s.id)
    AND NOT EXISTS (SELECT 1 FROM drawing_report_marks WHERE stroke_id = s.id)`;

  // The oldest plain marks of a sheet from before `before`, enough for one block; none if fewer than `least`
  function ripe(canvasId, before, least = BLOCK_MARKS) {
    // By id along the sheet, so that only as many are read as are needed
    const rows = sql(`${HOT.replace('strokes s JOIN', 'strokes s INDEXED BY idx_strokes_sheet CROSS JOIN')}
      WHERE s.canvas_id = ? AND s.created_at < ? AND ${PLAIN} ORDER BY s.id LIMIT ${BLOCK_MARKS}`).all(canvasId, before);
    return rows.length < least ? [] : rows.filter(canPack); // a mark that cannot be read stays what it is
  }

  // Puts a block in the place of its marks; for a transaction. Returns how many it holds: 0 if one of them
  // was removed, hidden or reported since.
  function put(canvasId, rows, data) {
    const asked = JSON.stringify(rows.map((r) => r.id));
    const still = sql(`SELECT COUNT(*) AS n FROM strokes s WHERE s.id IN (SELECT value FROM json_each(?)) AND ${PLAIN}`).get(asked).n;
    if (rows.length === 0 || still !== rows.length) return 0;
    const back = unpackMarks(data); // read again before the rows go: what counts is what comes out
    if (back.length !== rows.length || back.some((r, i) => r.id !== rows[i].id)) throw new Error('A block does not hold its marks');
    const low = (key) => back.reduce((m, r) => Math.min(m, r[key]), Infinity);
    const high = (key) => back.reduce((m, r) => Math.max(m, r[key]), -Infinity);
    const people = new Set(back.flatMap((r) => [r.session_id, r.painter_key ?? r.session_id]));
    const who = `,${[...people].join(',')},`;
    const sums = JSON.stringify(sumsOf(back));
    const bytes = data.length + who.length + sums.length + LINE_BYTES;
    count(canvasId, bytes - rows.reduce((sum, r) => sum + r.bytes, 0));
    countGuests(canvasId, rows.filter((r) => isGuest(r.id)).reduce((sum, r) => sum + bytes / rows.length - r.bytes, 0));
    sql(`INSERT INTO mark_blocks (canvas_id, first_id, last_id, n, bytes, minx, maxx, miny, maxy, min_q, max_q, min_at, max_at, people, sums, data)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(canvasId, back[0].id, back[back.length - 1].id, back.length, bytes,
      low('minx'), high('maxx'), low('miny'), high('maxy'), low('q'), high('q'), low('created_at'), high('created_at'),
      who, sums, data);
    const ids = JSON.stringify(back.map((r) => r.id));
    sql('DELETE FROM strokes_rt WHERE id IN (SELECT value FROM json_each(?))').run(ids);
    sql('DELETE FROM strokes WHERE id IN (SELECT value FROM json_each(?))').run(ids);
    return back.length;
  }

  // Packs up to one block at once; for a transaction. Returns how many marks it packed.
  function seal(canvasId, before, least) {
    const rows = ripe(canvasId, before, least);
    return rows.length === 0 ? 0 : put(canvasId, rows, packMarks(rows));
  }

  // The newest marks of a painter in blocks, later than `since`; at least `limit` if there are so many
  function newestOf(canvasId, painter, limit, since = 0) {
    const out = [];
    for (const meta of sql(`SELECT ${META} FROM mark_blocks WHERE canvas_id = ? AND last_id > ? AND instr(people, ?) > 0
      ORDER BY last_id DESC LIMIT ?`).iterate(canvasId, since, `,${painter},`, limit)) {
      for (const r of inside(meta)) if (r.painter_key === String(painter)) out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  }

  // What a block adds up to; `exact` counts mark by mark, as is always done when some were taken out
  const sums = (meta, exact = false, keep = () => true) => (meta.gone === null && !exact
    ? JSON.parse(meta.sums) : sumsOf([...inside(meta)].filter(keep)));

  // One line per mark for the statistics, without unpacking: [brush, painter, session, ink, time]. The time is
  // a guess between the first and the last mark of the same hand in the block.
  function* spread(meta) {
    for (const [brush, painter, session, n, ink, first, last] of sums(meta)) {
      for (let k = 0; k < n; k++) yield [brush, painter, session, ink / n, n > 1 ? first + (last - first) * (k / (n - 1)) : first];
    }
  }

  return { byIds, inBox, near, warm, after, each, chunk, blocks, packed, sums, spread, inside, newestOf, mayHold, takeOut, ripe, put, seal, forget() { cache.clear(); drewIn.clear(); } };
}
