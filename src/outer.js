// The zoom level of the outermost layer of every sheet, for the pictures on the faces of the shapes. Kept in
// memory: read once in small steps after the start, then every new stroke keeps it up to date. After strokes
// were taken away or hidden the sheet is read again a moment later.

import { flagCodeFromRow } from './safety.js';

const STEP = 4000; // rows per step, about 2 ms
const LATER_MS = 1500;
const MIN_Z = -11; // the farthest out anybody can draw

export function createOuterLayers(db) {
  const read = db.prepare(`SELECT id, q, flag, flag_override FROM strokes INDEXED BY idx_strokes_sheet
    WHERE canvas_id = ? AND id > ? AND removed_at IS NULL ORDER BY id LIMIT ${STEP}`);
  const coarsest = new Map(); // sheet id -> biggest q of what everybody may see
  const queue = new Set();
  let timer = 0;
  let busy = false;
  let stopped = false;

  async function run() {
    timer = 0;
    if (busy) return;
    busy = true;
    for (const id of queue) {
      queue.delete(id);
      let max = 0;
      for (let last = 0; ;) {
        await new Promise((resolve) => { setImmediate(resolve); });
        if (stopped) return;
        const rows = read.all(id, last);
        for (const r of rows) if (r.q > max && !flagCodeFromRow(r)) max = r.q;
        if (rows.length < STEP) break;
        last = rows[rows.length - 1].id;
      }
      if (queue.has(id)) continue; // changed meanwhile
      if (max > 0) coarsest.set(id, max); else coarsest.delete(id);
    }
    busy = false;
  }

  return {
    refresh(ids, ms = LATER_MS) {
      for (const id of ids) queue.add(id);
      if (timer || stopped) return;
      timer = setTimeout(run, ms);
      timer.unref();
    },
    note(id, stroke) { if (!stroke.f && !(coarsest.get(id) >= stroke.q)) coarsest.set(id, stroke.q); },
    // undefined while nothing is known
    zOf(id) {
      const q = coarsest.get(id);
      return q ? Math.max(MIN_Z, Number((-3 - Math.log2(q)).toFixed(3))) : undefined; // q = 1 / (8 * zoom)
    },
    stop() { stopped = true; clearTimeout(timer); },
  };
}
