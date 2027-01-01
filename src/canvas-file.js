// One canvas as one file: gzipped lines of JSON, to look at it (or to tune Safe Mode with it) somewhere else.
//
//   {"format":"infinite-canvas","version":1,"title":…,"safetyVersion":…}
//   {"sheet":null}            the flat canvas; "cube-2", "flat-space" and so on for the other sheets
//   {"id":…,"a":3,"brush":…}  its strokes, oldest first, with what Safe Mode and the moderators said
//   {"space":{"n":1,"in":0,…}}  a space: its shape, its place in the canvas (0) or in another space, its background,
//                             without a name; the sheets after it are its own
//   {"report":{…}}            drawings people reported (only for reading, an import skips them)
//   {"end":123}               the number of strokes, so a file that was cut off is noticed
//
// Nobody can be recognized in it: artists are numbered, and names, accounts, visitor and network keys, notes of
// reports and erased strokes stay out. An import never touches another canvas: it becomes a closed one of its own.

import { createGunzip } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { validateAndDecodeStroke } from '../public/shared/codec.js';
import { parseFaceKey, parseSpaceKey } from '../public/shared/solids.js';
import { cleanBackground } from '../public/shared/backgrounds.js';
import { cleanSpot } from '../public/shared/spaces.js';
import { clearCanvas } from './clear-canvas.js';
import { spacesFor } from './spaces.js';
import { CURRENT_SAFETY_VERSION } from './safety.js';
import { attachViews, readSpacePart } from './space-strokes.js';
import { MAX_CHILD_SHEETS_PER_ROOT, MAX_DIVE_ID, saveStroke } from './strokes.js';

const FORMAT = 'infinite-canvas';
const VERSION = 1;
const READ_STEP = 400; // rows between two pauses, so nobody who is drawing has to wait
const SAVE_STEP = 40;
const MAX_FILE_BYTES = 512 * 1024 * 1024;
const MAX_TEXT_BYTES = 3 * 1024 * 1024 * 1024; // unpacked
const MAX_LINE_BYTES = 4 * 1024 * 1024;
const MAX_STROKES = 3_000_000;
const MAX_SPACES = 20_000;
const UNFINISHED = 'unfinished_import';

const pause = () => new Promise((resolve) => { setImmediate(resolve); });
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const line = (o) => `${JSON.stringify(o)}\n`;

// ---- export ----

export function canvasFileName(canvas) {
  const name = canvas.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `canvas-${canvas.id}${name ? `-${name}` : ''}.canvas.gz`;
}

export async function* exportCanvas(dbCtx, root) {
  const { db, stmts } = dbCtx;
  const diveOf = db.prepare('SELECT dive FROM strokes_dive WHERE id = ?');
  const read = (sheetId, last) => dbCtx.marks.chunk(sheetId, last, READ_STEP).map((r) => ({
    ...r, artist: `${r.painter_key ?? r.session_id}\n${r.author_name ?? ''}`, dive: diveOf.get(r.id)?.dive,
  }));
  const artists = new Map();
  let total = 0;
  yield line({
    format: FORMAT, version: VERSION, title: root.title, startedAt: root.started_at, closedAt: root.closed_at,
    maxBytes: root.max_bytes, safetyVersion: stmts.getMeta.get('safety_version')?.value ?? null,
  });
  // The canvas, then its spaces as they are now, those outside first. Spaces that lie nowhere stay out.
  const parts = [{ id: root.id, space: null }];
  for (let at = 0; at < parts.length; at++) {
    for (const { homeId, solid, on, face, x, y, z, isPublic, bg } of spacesFor(dbCtx).list(parts[at].id)) {
      parts.push({ id: homeId, space: { n: parts.length, in: at, solid, on, face, x, y, z, public: isPublic, bg } });
    }
  }
  const sheets = parts.flatMap(({ id, space }) => [{ space, sheet: stmts.getCanvasById.get(id) }, ...stmts.listChildSheets.all(id).map((sheet) => ({ sheet }))]);
  for (const { space, sheet } of sheets) {
    if (space) yield line({ space });
    yield line({ sheet: sheet.face });
    for (let last = 0; ;) {
      const rows = attachViews(dbCtx, read(sheet.id, last), sheet.face);
      let text = '';
      for (const r of rows) {
        if (!artists.has(r.artist)) artists.set(r.artist, artists.size + 1);
        text += line({
          id: r.id, a: artists.get(r.artist), brush: r.brush, color: r.color, opacity: r.opacity, width: r.width, seed: r.seed,
          ox: r.ox, oy: r.oy, q: r.q, pts: Buffer.from(r.pts).toString('base64'), t: r.created_at,
          view: r.view && { ...r.view, a: r.view.a ?? [0, 0] }, dive: r.dive ?? undefined, flag: r.flag ?? undefined, reason: r.flag_reason ?? undefined,
          score: r.flag_score ?? undefined, override: r.flag_override ?? undefined,
        });
      }
      total += rows.length;
      if (text) yield text;
      if (rows.length < READ_STEP) break;
      last = rows[rows.length - 1].id;
      await pause();
    }
  }
  const marks = db.prepare(`SELECT m.stroke_id AS id FROM drawing_report_marks m JOIN strokes s ON s.id = m.stroke_id
    WHERE m.report_id = ? AND s.removed_at IS NULL ORDER BY s.id`);
  for (const r of db.prepare("SELECT id, state FROM drawing_reports WHERE root_id = ? AND state != 'gone' ORDER BY id").all(root.id)) {
    const strokes = marks.all(r.id).map((m) => m.id);
    const reasons = stmts.listReporters.all(r.id).map((p) => p.reason);
    if (strokes.length > 0) yield line({ report: { state: r.state, reasons, strokes } });
  }
  yield line({ end: total });
}

// ---- import ----

async function* limited(source) {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > MAX_FILE_BYTES) throw bad('This file is too large.', 413);
    yield chunk;
  }
}

async function* linesOf(source) {
  let rest = [];
  let held = 0;
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > MAX_TEXT_BYTES) throw bad('This file is too large.', 413);
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      const part = chunk.subarray(from, at);
      yield (held > 0 ? Buffer.concat([...rest, part]) : part).toString('utf8');
      rest = [];
      held = 0;
      from = at + 1;
    }
    if (from < chunk.length) {
      rest.push(chunk.subarray(from));
      held += chunk.length - from;
      if (held > MAX_LINE_BYTES) throw bad('This is not a canvas file.');
    }
  }
}

function parseLine(text) {
  let o = null;
  try { o = JSON.parse(text); } catch { /* below */ }
  if (!o || typeof o !== 'object') throw bad('This is not a canvas file.');
  return o;
}

const isTime = (t) => Number.isSafeInteger(t) && t > 0;

function readHead(text, limits) {
  const head = parseLine(text);
  if (head.format !== FORMAT) throw bad('This is not a canvas file.');
  if (head.version !== VERSION) throw bad('This file comes from another version of Infinite Canvas.');
  const mark = ' (imported)';
  const title = (typeof head.title === 'string' ? head.title.trim() : '') || 'Canvas';
  return {
    title: (title.endsWith(mark) ? title.slice(0, -mark.length) : title).slice(0, limits.TITLE_MAX_LEN - mark.length) + mark,
    startedAt: isTime(head.startedAt) ? head.startedAt : null,
    closedAt: isTime(head.closedAt) ? head.closedAt : null,
    maxBytes: isTime(head.maxBytes) ? head.maxBytes : 1,
    safetyVersion: head.safetyVersion,
  };
}

function readAnchor(a) {
  if (a === undefined) return null; // from an older version
  if (!Array.isArray(a) || a.length !== 2 || !a.every((v) => Number.isFinite(v) && Math.abs(v) <= 2 ** 40)) throw bad('Invalid place');
  return a;
}

// A line of the file gets the same checks as a stroke somebody sends while drawing.
function readStroke(o, inSpace, limits) {
  const parsed = validateAndDecodeStroke(o, limits);
  const space = inSpace ? readSpacePart(o.view, parsed, limits) : null;
  if (space) parsed.bytes = space.bytes;
  if (space) parsed.ink = space.ink;
  if (space) space.anchor = readAnchor(o.view.a);
  const { a, t, dive = null, flag = null, reason = null, score = null, override = null } = o;
  const ok = isTime(t) && Number.isSafeInteger(a) && a > 0
    && (dive === null || (Number.isInteger(dive) && dive > 0 && dive <= MAX_DIVE_ID))
    && [null, 'nsfw', 'hate'].includes(flag) && [null, 'nsfw', 'safe'].includes(override)
    && (reason === null || (typeof reason === 'string' && /^[\w -]{1,40}$/.test(reason)))
    && (score === null || Number.isFinite(score));
  if (!ok) throw bad('Invalid stroke');
  return { parsed, space, a, t, dive, flag, reason, score, override };
}

export function createCanvasImporter(dbCtx, limits) {
  const { db, stmts } = dbCtx;
  let busy = false;
  const homes = db.prepare('SELECT home_id AS id FROM spaces WHERE main_id = ? ORDER BY id');
  const setMeta = (value) => (value === null
    ? db.prepare('DELETE FROM app_meta WHERE key = ?').run(UNFINISHED) : stmts.setMeta.run(UNFINISHED, String(value)));

  // Takes an unfinished import out again, step by step.
  function* clear(rootId) {
    for (const { id } of homes.all(rootId).reverse()) yield* clearCanvas(dbCtx, id, () => db.prepare('DELETE FROM spaces WHERE home_id = ?').run(id));
    yield* clearCanvas(dbCtx, rootId, () => {
      db.prepare('DELETE FROM people WHERE name GLOB ?').run(`import:${rootId}:*`);
      setMeta(null);
    });
  }

  async function save(lines) {
    const first = await lines.next();
    if (first.done) throw bad('This is not a canvas file.');
    const head = readHead(first.value, limits);
    const nowMs = Date.now();
    // Without a closing time it is in no list yet
    const rootId = dbCtx.tx(() => {
      const id = Number(db.prepare(`INSERT INTO canvases (title, state, started_at, close_reason, max_bytes)
        VALUES (?, 'closed', ?, 'master', ?)`).run(head.title, head.startedAt ?? nowMs, head.maxBytes).lastInsertRowid);
      setMeta(id);
      return id;
    });
    try {
      let sheets = new Map(); // of the canvas or the space that is being read: face -> { id, bytes, count }
      const roots = [{ id: rootId, sheets }]; // the canvas, then its spaces
      const artists = new Set();
      let sheet = null;
      let waiting = [];
      let total = 0;
      let end = null;
      const flush = async () => {
        const list = waiting;
        waiting = [];
        if (list.length === 0) return;
        dbCtx.tx(() => {
          for (const s of list) {
            const who = `import:${rootId}:${s.a}`;
            if (!artists.has(s.a)) stmts.addPeople.run(who, who, who);
            artists.add(s.a);
            const id = saveStroke(dbCtx, sheet.id, { sessionId: who, ipKey: who, painterKey: who }, s.parsed, { space: s.space, dive: s.dive, at: s.t });
            if (s.flag) stmts.updateStrokeFlag.run(s.flag, s.reason, s.score, id);
            if (s.override) stmts.setStrokeFlagOverride.run(s.override, id, sheet.id);
          }
        });
        await pause();
      };
      for await (const text of lines) {
        if (end !== null) throw bad('This is not a canvas file.');
        const o = parseLine(text);
        if ('end' in o) { end = o.end; continue; }
        if ('report' in o || 'claim' in o) continue; // claims: in files from before v2.0
        if ('space' in o) {
          await flush();
          const spot = cleanSpot(o.space);
          const bg = cleanBackground(o.space?.bg ?? null);
          const outer = Number.isInteger(o.space?.in) ? roots[o.space.in] : null;
          if (!spot || bg === undefined || !outer || sheets.size === 0 || o.space.n !== roots.length || roots.length > MAX_SPACES) throw bad('This is not a canvas file.');
          sheets = new Map();
          sheet = null;
          const id = dbCtx.tx(() => {
            const home = Number(db.prepare(`INSERT INTO canvases (title, state, started_at, close_reason, max_bytes, space_id)
              VALUES ('Space', 'closed', ?, 'master', ?, 0)`).run(head.startedAt ?? nowMs, limits.SPACE_MAX_BYTES).lastInsertRowid);
            spacesFor(dbCtx).addImported({ mainId: rootId, homeId: home, outerId: outer.id, spot, isPublic: o.space.public === true, bg }, nowMs);
            return home;
          });
          roots.push({ id, sheets });
          continue;
        }
        if ('sheet' in o) {
          await flush();
          const face = o.sheet;
          if (sheets.has(face) || (face === null) !== (sheets.size === 0) || sheets.size > MAX_CHILD_SHEETS_PER_ROOT
            || (face !== null && !parseFaceKey(face) && !parseSpaceKey(face))) throw bad('This is not a canvas file.');
          const home = roots.at(-1).id;
          const id = face === null ? home : Number(stmts.insertChildSheet.run(
            head.title, 'closed', head.startedAt ?? nowMs, null, null, 'master', head.maxBytes, home, face,
          ).lastInsertRowid);
          sheet = { id, bytes: 0, count: 0, inSpace: face !== null && Boolean(parseSpaceKey(face)) };
          sheets.set(face, sheet);
          continue;
        }
        if (!sheet) throw bad('This is not a canvas file.');
        if (++total > MAX_STROKES) throw bad('This file is too large.', 413);
        let stroke;
        try { stroke = readStroke(o, sheet.inSpace, limits); } catch (err) { throw bad(`Stroke ${total} of this file is damaged (${err.message}).`); }
        sheet.bytes += stroke.parsed.bytes;
        sheet.count += 1;
        waiting.push(stroke);
        if (waiting.length >= SAVE_STEP) await flush();
      }
      await flush();
      if (end !== total || roots.some((r) => r.sheets.size === 0)) throw bad('This file is not complete. Please export it again.');

      const finish = db.prepare(`UPDATE canvases SET closed_at = ?, max_bytes = ?, bytes = ?, stroke_count = ?, rev = 1,
        total_bytes = ?, total_strokes = ? WHERE id = ?`);
      dbCtx.tx(() => {
        for (const root of roots) {
          const add = (key) => [...root.sheets.values()].reduce((n, s) => n + s[key], 0);
          const bytes = add('bytes');
          const most = Math.max(root.id === rootId ? head.maxBytes : limits.SPACE_MAX_BYTES, bytes);
          for (const s of root.sheets.values()) finish.run(head.closedAt ?? nowMs, most, s.bytes, s.count, s.id === root.id ? bytes : 0, s.id === root.id ? add('count') : 0, s.id);
        }
        setMeta(null);
      });
      const ids = roots.flatMap((r) => [...r.sheets.values()].map((s) => s.id));
      dbCtx.spatial.outer.refresh(ids);
      return { rootId, sheetIds: ids, needsCheck: head.safetyVersion !== CURRENT_SAFETY_VERSION };
    } catch (err) {
      for (const _ of clear(rootId)) await pause();
      throw err;
    }
  }

  return {
    // After a crash or a restart in the middle of an import
    clearLeftover() {
      const id = Number(stmts.getMeta.get(UNFINISHED)?.value);
      if (id > 0) for (const _ of clear(id));
    },
    // `source` gives the bytes of the file
    async run(source) {
      if (busy) throw bad('Another import is still running.', 409);
      busy = true;
      try {
        let result = null;
        await pipeline(Readable.from(limited(source)), createGunzip(), async (text) => { result = await save(linesOf(text)); });
        return result;
      } catch (err) {
        if (String(err.code).startsWith('Z_')) throw bad('This is not a canvas file, or it is damaged.');
        throw err;
      } finally {
        busy = false;
      }
    },
  };
}
