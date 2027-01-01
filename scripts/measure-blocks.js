// How small the marks of a database get: node scripts/measure-blocks.js <canvas.db> [marks per block] [every nth block]
import { DatabaseSync } from 'node:sqlite';
import { packMarks, unpackMarks } from '../src/mark-block.js';

const [file, size = 512, every = 40] = process.argv.slice(2);
const db = new DatabaseSync(file, { readOnly: true });
let marks = 0;
let bytes = 0;
let packMs = 0;
let readMs = 0;
let nr = 0;
for (const { id, n } of db.prepare('SELECT canvas_id AS id, COUNT(*) AS n FROM strokes GROUP BY canvas_id').all()) {
  const read = db.prepare('SELECT * FROM strokes WHERE canvas_id = ? ORDER BY id LIMIT ? OFFSET ?');
  for (let at = 0; at < n; at += Number(size)) {
    if (nr++ % Number(every) !== 0) continue;
    const rows = read.all(id, Number(size), at);
    const t0 = performance.now();
    const block = packMarks(rows);
    const t1 = performance.now();
    if (unpackMarks(block).length !== rows.length) throw new Error('Marks got lost');
    readMs += performance.now() - t1;
    packMs += t1 - t0;
    marks += rows.length;
    bytes += block.length;
  }
}
const per = (ms) => `${Math.round((ms / marks) * 1000)} µs`;
console.log(`${marks} marks, ${(bytes / marks).toFixed(1)} bytes each; packing ${per(packMs)}, reading ${per(readMs)} per mark`);
