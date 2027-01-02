// "My Drawings": what one person drew on a canvas and in the spaces on it, put together into drawings, the newest
// first. With an account everything drawn with it, and what was drawn without one in this browser; without an account
// only the latter. So nobody else who uses the browser later learns what an account drew.

import { attachViews } from './space-strokes.js';
import { describeGroup, groupFlaggedRows } from './flagged.js';
import { spacesFor } from './spaces.js';

const MAX_DRAWINGS = 60;
const MAX_MARKS = 3000; // the newest ones
const SLICE_MS = 6; // longest piece of work before others get their turn
const WORK_MS = 2500; // after that the answer is what was found so far
const PICTURE_MARKS = 24;
const PICTURE_POINTS = 10;

const pause = () => new Promise((resolve) => { setImmediate(resolve); });

// A small sketch: [[color, width, x, y, x, y, ...], ...], the longer side 100
function pictureOf({ preview, bbox }) {
  const k = 100 / Math.max(bbox.maxx - bbox.minx, bbox.maxy - bbox.miny, 1e-4);
  const thin = (list, most) => (list.length <= most ? list : Array.from({ length: most }, (_, i) => list[Math.round((i * (list.length - 1)) / (most - 1))]));
  return thin(preview, PICTURE_MARKS).map((m) => [m.color, Math.max(1, Math.round(m.width * k)),
    ...thin(m.pts, PICTURE_POINTS).flatMap(([x, y]) => [Math.round((x - bbox.minx) * k), Math.round((y - bbox.miny) * k)])]);
}

export function createMyDrawings(dbCtx, limits) {
  const { db, stmts, marks } = dbCtx;
  const spaces = spacesFor(dbCtx);
  const sheetsOf = db.prepare('SELECT id, parent_id, face FROM canvases WHERE id IN (SELECT value FROM json_each(:homes)) OR parent_id IN (SELECT value FROM json_each(:homes))');
  const personOf = db.prepare('SELECT id FROM people WHERE name = ?');
  const ROWS = 'SELECT s.*, rt.minx, rt.maxx, rt.miny, rt.maxy FROM strokes s JOIN strokes_rt rt ON rt.id = s.id';
  const byAccount = db.prepare(`${ROWS} WHERE s.user_id = ? AND s.removed_at IS NULL
    AND s.canvas_id IN (SELECT value FROM json_each(?)) ORDER BY s.id DESC LIMIT ${MAX_MARKS + 1}`);
  const byBrowser = db.prepare(`${ROWS} WHERE s.canvas_id IN (SELECT value FROM json_each(?)) AND s.painter_key = ?
    AND s.user_id IS NULL AND s.removed_at IS NULL ORDER BY s.id DESC LIMIT ${MAX_MARKS + 1}`);

  // { drawings, more }: `more` when there are older ones that are not in the list
  return async function myDrawings(root, { userId = null, painterKey = null }) {
    const mainId = spaces.mainOf(root.id);
    const homes = new Map([[mainId, null], ...spaces.all(mainId).map((s) => [s.homeId, s])]);
    const sheets = new Map(sheetsOf.all({ homes: JSON.stringify([...homes.keys()]) }).map((s) => [s.id, s]));
    const ids = JSON.stringify([...sheets.keys()]);
    const painter = painterKey === null ? null : personOf.get(painterKey)?.id ?? null;
    const isMine = (r) => (r.user_id === null || r.user_id === undefined ? painter !== null && r.painter_key === String(painter) : r.user_id === userId);

    const rows = [
      ...(userId === null ? [] : byAccount.all(userId, ids)),
      ...(painter === null ? [] : byBrowser.all(ids, String(painter))),
    ];
    // The packed ones, from the newest block on. Read in the same turn as the rows, so that none is missed in between
    const blocks = userId === null && painter === null ? [] : marks.blocks({ sheets: [...sheets.keys()], person: userId === null ? painter : null }).reverse();
    let more = false;
    let packed = 0;
    let worked = 0;
    let since = performance.now();
    for (const meta of blocks) {
      if (packed > MAX_MARKS || worked > WORK_MS) { more = true; break; }
      if (performance.now() - since > SLICE_MS) {
        worked += performance.now() - since;
        await pause();
        since = performance.now();
      }
      if (!marks.mayHold(meta, { userId, painter })) continue;
      for (const r of marks.inside(meta)) if (isMine(r)) { rows.push(r); packed++; }
    }
    rows.sort((a, b) => b.id - a.id);
    if (rows.length > MAX_MARKS) { rows.length = MAX_MARKS; more = true; }

    const bySheet = new Map();
    for (const r of rows) {
      if (!bySheet.has(r.canvas_id)) bySheet.set(r.canvas_id, []);
      bySheet.get(r.canvas_id).push({ ...r, flag: null, flag_reason: null, flag_score: null }); // hidden or not, it is one drawing
    }
    const found = [];
    for (const [sheetId, list] of bySheet) {
      await pause();
      const sheet = sheets.get(sheetId);
      for (const g of groupFlaggedRows(attachViews(dbCtx, list, sheet.face))) {
        found.push({ sheet, rows: g, last: g.reduce((a, b) => (b.id > a.id ? b : a)) });
      }
    }
    found.sort((a, b) => b.last.id - a.last.id);
    if (found.length > MAX_DRAWINGS) { found.length = MAX_DRAWINGS; more = true; }
    const drawings = found.map(({ sheet, rows: g, last }) => {
      const d = describeGroup(sheet, g, limits);
      const home = sheet.parent_id ?? sheet.id;
      const space = homes.get(home);
      return {
        id: last.id, canvasId: sheet.id, home, ...(space ? { space: spaces.nameOf(space) } : {}),
        solid: d.solid || 'flat', face: d.faceIndex, ...(d.view ? { view: d.view } : {}),
        x: d.x, y: d.y, z: d.z, bbox: d.bbox, marks: d.strokeCount, at: last.created_at, picture: pictureOf(d),
      };
    });
    return { drawings, more };
  };
}
