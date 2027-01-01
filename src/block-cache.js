// Blocks of old marks (mark-store.js) that were unpacked lately, and the ids and boxes of many more: most
// questions are about a place or a few marks, and those alone tell that a block has nothing of it.

import { unpackMarks } from './mark-block.js';

const BLOCKS = 24; // about 12 MB of unpacked marks
const SKETCHES = 1024; // at most 20 MB

export function createBlockCache(db) {
  const unpacked = new Map(); // block id -> rows, least recently used first
  const sketches = new Map(); // block id -> { ids, boxes: [minx, maxx, miny, maxy, ...] } of its rows, by id
  let read = null;

  function keep(map, id, value, most) {
    map.delete(id);
    map.set(id, value);
    if (map.size > most) map.delete(map.keys().next().value);
    return value;
  }

  // All marks of a block, also those taken out; the same objects for everyone, so nobody may change them
  function open(meta) {
    let rows = unpacked.get(meta.id);
    if (!rows) {
      read ??= db.prepare('SELECT data FROM mark_blocks WHERE id = ?');
      rows = unpackMarks(read.get(meta.id).data);
      for (const r of rows) r.canvas_id = meta.canvas_id;
      if (!sketches.has(meta.id)) {
        keep(sketches, meta.id, {
          ids: Float64Array.from(rows, (r) => r.id),
          boxes: Float64Array.from(rows.flatMap((r) => [r.minx, r.maxx, r.miny, r.maxy])),
        }, SKETCHES);
      }
    }
    return keep(unpacked, meta.id, rows, BLOCKS);
  }

  function sketch(meta) {
    if (!sketches.has(meta.id)) open(meta);
    return keep(sketches, meta.id, sketches.get(meta.id), SKETCHES);
  }

  // The place of a mark in a block, or -1
  function placeOf(meta, id) {
    const { ids } = sketch(meta);
    let low = 0;
    for (let high = ids.length; low < high;) {
      const mid = (low + high) >> 1;
      if (ids[mid] < id) low = mid + 1; else high = mid;
    }
    return ids[low] === id ? low : -1;
  }

  // The places in a block whose boxes touch `box`
  function* touching(meta, box) {
    const b = sketch(meta).boxes;
    for (let i = 0, at = 0; at < b.length; i++, at += 4) {
      if (b[at + 1] >= box.minx && b[at] <= box.maxx && b[at + 3] >= box.miny && b[at + 2] <= box.maxy) yield i;
    }
  }

  return { open, placeOf, touching, knows: (meta) => sketches.has(meta.id), clear() { unpacked.clear(); sketches.clear(); } };
}
