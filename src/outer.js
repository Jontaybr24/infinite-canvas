// The zoom level of the outermost layer of every sheet, for the pictures on the faces of the shapes. Kept in
// memory: read once in small steps after the start, then every new stroke keeps it up to date. After strokes
// were taken away or hidden the sheet is read again a moment later, if they were among the outermost.

import { marksOf } from './mark-store.js';
import { flagCodeFromRow } from './safety.js';

const STEP = 4000; // rows per step, about 2 ms
const LATER_MS = 1500;
const FEW = 400; // so many strokes are looked at one by one
const MIN_Z = -11; // the farthest out anybody can draw

export function createOuterLayers(db) {
  const read = db.prepare(`SELECT id, q, flag, flag_override FROM strokes INDEXED BY idx_strokes_sheet
    WHERE canvas_id = ? AND id > ? AND removed_at IS NULL ORDER BY id LIMIT ${STEP}`);
  const coarsest = new Map(); // sheet id -> biggest q of what everybody may see
  const queue = new Set();
  let timer = 0;
  let reading = null; // the sheet that is being read
  let busy = false;
  let stopped = false;

  async function run() {
    timer = 0;
    if (busy) return;
    busy = true;
    for (const id of queue) {
      queue.delete(id);
      reading = id;
      let max = 0;
      for (const b of marksOf(db).blocks({ sheets: [id] })) { // packed marks are never hidden
        if (b.max_q > max) for (const r of b.gone === null ? [{ q: b.max_q }] : marksOf(db).inside(b)) max = Math.max(max, r.q);
      }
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
    reading = null;
    busy = false;
  }

  return {
    // Strokes of a sheet were taken away, hidden or shown again. Reading 600,000 strokes takes 0.4 s, and most
    // of the time (somebody undoes a line) nothing can have changed.
    changed(id, strokeIds) {
      const top = coarsest.get(id);
      if (top !== undefined && id !== reading && !queue.has(id) && strokeIds.length <= FEW && marksOf(db).byIds(strokeIds).every((s) => s.q < top)) return;
      this.refresh([id]);
    },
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
