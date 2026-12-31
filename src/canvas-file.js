// One canvas as one file: gzipped lines of JSON, to look at it (or to tune Safe Mode with it) somewhere else.
//
//   {"format":"infinite-canvas","version":1,"title":…,"safetyVersion":…}
//   {"sheet":null}            the flat canvas; "cube-2", "flat-space" and so on for the other sheets
//   {"id":…,"a":3,"brush":…}  its strokes, oldest first, with what Safe Mode and the moderators said
//   {"claim":{…}}             claimed spaces: their place and background, without a name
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
import { cleanBackground, cleanPlace } from '../public/shared/claims.js';
import { MAX_PER_CANVAS, claimsFor } from './claims.js';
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
  const read = db.prepare(`
    SELECT s.id, COALESCE(s.painter_key, s.session_id) || char(10) || COALESCE(s.author_name, '') AS artist, s.brush, s.color, s.opacity, s.width, s.seed,
           s.ox, s.oy, s.q, s.pts, s.created_at, s.flag, s.flag_reason, s.flag_score, s.flag_override,
           (SELECT dive FROM strokes_dive WHERE id = s.id) AS dive
    FROM strokes s WHERE s.canvas_id = ? AND s.id > ? AND s.removed_at IS NULL ORDER BY s.id LIMIT ${READ_STEP}`);
  const artists = new Map();
  let total = 0;
  yield line({
    format: FORMAT, version: VERSION, title: root.title, startedAt: root.started_at, closedAt: root.closed_at,
    maxBytes: root.max_bytes, safetyVersion: stmts.getMeta.get('safety_version')?.value ?? null,
  });
  for (const sheet of [root, ...stmts.listChildSheets.all(root.id)]) {
    yield line({ sheet: sheet.face });
    for (let last = 0; ;) {
      const rows = attachViews(dbCtx, read.all(sheet.id, last), sheet.face);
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
  for (const { solid, x, y, r, bg } of claimsFor(dbCtx).list(root.id)) yield line({ claim: { solid, x, y, r, bg } });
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
  const setMeta = (value) => (value === null
    ? db.prepare('DELETE FROM app_meta WHERE key = ?').run(UNFINISHED) : stmts.setMeta.run(UNFINISHED, String(value)));

  // Takes an unfinished import out again, step by step.
  function* clear(rootId) {
    const step = `(SELECT id FROM strokes WHERE canvas_id = ? ORDER BY id LIMIT ${READ_STEP})`;
    const sheets = [...stmts.listChildSheets.all(rootId).map((s) => s.id), rootId];
    for (const id of sheets) {
      const parts = ['strokes_rt', 'strokes_space_rt', 'strokes_space', 'strokes_dive', 'strokes']
        .map((table) => db.prepare(`DELETE FROM ${table} WHERE id IN ${step}`));
      while (dbCtx.tx(() => parts.map((p) => p.run(id).changes).at(-1)) > 0) yield;
    }
    dbCtx.tx(() => {
      claimsFor(dbCtx).clear(rootId);
      for (const table of ['user_bookmarks', 'flag_reviews', 'drawing_reports']) {
        for (const id of sheets) db.prepare(`DELETE FROM ${table} WHERE canvas_id = ?`).run(id);
      }
      for (const id of sheets) db.prepare('DELETE FROM canvases WHERE id = ?').run(id);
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
      const sheets = new Map(); // face -> { id, bytes, count }
      const artists = new Set();
      let sheet = null;
      let waiting = [];
      const claims = [];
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
        if ('report' in o) continue;
        if ('claim' in o) {
          const place = cleanPlace(o.claim);
          const bg = cleanBackground(o.claim?.bg ?? null);
          if (!place || bg === undefined || claims.length >= MAX_PER_CANVAS) throw bad('This is not a canvas file.');
          claims.push({ place, bg });
          continue;
        }
        if ('sheet' in o) {
          await flush();
          const face = o.sheet;
          if (sheets.has(face) || (face === null) !== (sheets.size === 0) || sheets.size > MAX_CHILD_SHEETS_PER_ROOT
            || (face !== null && !parseFaceKey(face) && !parseSpaceKey(face))) throw bad('This is not a canvas file.');
          const id = face === null ? rootId : Number(stmts.insertChildSheet.run(
            head.title, 'closed', head.startedAt ?? nowMs, null, null, 'master', head.maxBytes, rootId, face,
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
      if (end !== total || sheets.size === 0) throw bad('This file is not complete. Please export it again.');

      const bytes = [...sheets.values()].reduce((n, s) => n + s.bytes, 0);
      const finish = db.prepare(`UPDATE canvases SET closed_at = ?, max_bytes = ?, bytes = ?, stroke_count = ?, rev = 1,
        total_bytes = ?, total_strokes = ? WHERE id = ?`);
      dbCtx.tx(() => {
        for (const c of claims) claimsFor(dbCtx).addImported(rootId, c.place, c.bg, nowMs);
        for (const s of sheets.values()) {
          const isRoot = s.id === rootId;
          finish.run(head.closedAt ?? nowMs, Math.max(head.maxBytes, bytes), s.bytes, s.count, isRoot ? bytes : 0, isRoot ? total : 0, s.id);
        }
        setMeta(null);
      });
      const ids = [...sheets.values()].map((s) => s.id);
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
