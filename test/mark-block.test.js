import assert from 'node:assert/strict';
import test from 'node:test';
import { BRUSH_META } from '../public/shared/brushes/meta.js';
import { decodePoints, encodePoints } from '../public/shared/codec.js';
import { leanMark } from '../public/shared/lean.js';
import { packMarks, unpackMarks } from '../src/mark-block.js';

// Marks as the database holds them, drawn at many zooms with all brushes
function rowsOf(n, more = () => ({})) {
  const rows = [];
  let id = 1000;
  for (let i = 0; i < n; i++) {
    const zoom = (i % 24) * 0.97 - 11;
    const px = 2 ** -zoom;
    const q = px / 8;
    const ox = Math.sin(i) * 900 * px;
    const oy = Math.cos(i * 1.7) * 700 * px;
    const points = Array.from({ length: 1 + (i % 40) }, (_, k) => ({
      x: ox + k * 3.3 * px, y: oy + Math.sin(k / 3 + i) * 20 * px, p: 0.5 + 0.4 * Math.sin(k / 5),
    }));
    id += 1 + (i % 3);
    rows.push({
      id, session_id: String(1 + (i % 4)), ip_key: '9', painter_key: i % 5 ? '7' : null, user_id: i % 7 ? null : 3,
      author_name: i % 7 ? null : 'Zoë 山', brush: BRUSH_META[i % BRUSH_META.length].id, color: ['#112233', '#ff00aa'][i % 2],
      opacity: 0.8, width: 7 * px, seed: (i * 2654435761) >>> 0, ox, oy, q, pts: encodePoints(points, ox, oy, q),
      created_at: 1_790_000_000_000 + i * 1234, ...more(i),
    });
  }
  return rows;
}

test('marks come out of a block as they went in, in lean form', () => {
  const rows = rowsOf(300);
  const back = unpackMarks(packMarks(rows));
  assert.equal(back.length, rows.length);
  back.forEach((b, i) => {
    const r = rows[i];
    const m = leanMark({ ...r, points: decodePoints(r.pts, r.ox, r.oy, r.q) });
    for (const key of ['id', 'session_id', 'ip_key', 'painter_key', 'user_id', 'author_name', 'brush', 'color', 'created_at']) {
      assert.equal(b[key], r[key], key);
    }
    for (const key of ['opacity', 'width', 'ox', 'oy', 'q']) assert.equal(b[key], m[key], key);
    assert.deepEqual(new Uint8Array(b.pts), new Uint8Array(m.pts));
    assert.ok(b.seed === r.seed || b.seed === 0);
    assert.ok(b.minx <= b.ox && b.maxx >= b.ox && b.extent > 0 && b.ink > 0);
  });
  assert.ok(back.some((b) => b.seed !== 0));
});

test('packing a second time changes nothing', () => {
  const once = unpackMarks(packMarks(rowsOf(120)));
  assert.deepEqual(unpackMarks(packMarks(once)), once);
});

test('a block is small, and a damaged one is refused', () => {
  const block = packMarks(rowsOf(512));
  assert.ok(block.length / 512 < 60, `${block.length / 512} bytes per mark`);
  assert.throws(() => unpackMarks(block.subarray(0, block.length >> 1)));
  assert.throws(() => unpackMarks(Buffer.concat([Buffer.from([99]), block.subarray(1)])), /version/);
});

test('far marks and long times keep their place', () => {
  const rows = rowsOf(4, (i) => {
    const q = 2 ** -12 / 8;
    const ox = (i % 2 ? 1 : -1) * (2 ** 30 - 5);
    return { q, ox, oy: ox, width: 0.001, pts: encodePoints([{ x: ox, y: ox, p: 0.5 }], ox, ox, q) };
  });
  unpackMarks(packMarks(rows)).forEach((b, i) => assert.ok(Math.abs(b.ox - rows[i].ox) <= 2 * rows[i].q));
});
