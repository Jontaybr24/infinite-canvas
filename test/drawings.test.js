// What one tap means: a figure or a word out of several that the same hand drew next to each other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';
import { startCanvas } from '../src/canvases.js';
import { encodePoints, toBase64 } from '../public/shared/codec.js';
import { createDrawingFinder } from '../src/drawings.js';

const arc = (cx, cy, r, from = 0, to = 2, n = 24) => Array.from({ length: n + 1 }, (_, i) => {
  const a = Math.PI * (from + ((to - from) * i) / n);
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
});

async function sheet(fn) {
  const clock = { now: Date.now() };
  const app = createApp({ env: { MASTER_PASSWORD: 'pw', NODE_ENV: 'test' }, dataDir: ':memory:', now: () => clock.now });
  startCanvas(app.dbCtx, { title: 'Scene', closesAt: null }, clock.now, app.config);
  const { port } = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const cid = app.dbCtx.stmts.getOpenCanvas.get().id;
  let cookie = '';
  const draw = async (pts, width, extra = {}) => {
    const q = 0.125;
    clock.now += 1000;
    const o = pts.map(([x, y]) => ({ x, y, p: 0.6 }));
    const res = await fetch(`${base}/api/canvases/${cid}/strokes`, {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ brush: 'pen', color: '#18181b', opacity: 1, width, seed: 1, ox: o[0].x, oy: o[0].y, q, pts: toBase64(encodePoints(o, o[0].x, o[0].y, q)), ...extra }),
    });
    const set = res.headers.getSetCookie().map((c) => c.split(';')[0]);
    if (set.length) cookie = set.join('; ');
    const json = await res.json();
    assert.equal(res.status, 201, JSON.stringify(json));
    return json.stroke.id;
  };
  const get = async (url) => (await fetch(base + url, { headers: { Cookie: cookie } })).json();
  const post = async (url, body) => (await fetch(base + url, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) }));
  try { await fn({ app, draw, get, post, find: (id) => createDrawingFinder(app.dbCtx).find(id).ids }); } finally { await app.close(); }
}

test('a tap means one figure or one word, even when soft wide marks lie next to each other', async () => {
  await sheet(async ({ draw, find, get, post, app }) => {
    // Two soft balls that touch, with a dot in each; a word below them; a dashed line on the left
    const balls = [await draw(arc(560, 400, 30), 60), await draw(arc(680, 400, 30), 60), await draw([[560, 400], [562, 401]], 14), await draw([[680, 400], [682, 401]], 14)];
    const word = [
      await draw(arc(365, 560, 30, 0.3, 1.7), 10), await draw([[400, 530], [420, 590], [440, 530]], 10),
      await draw([[455, 590], [457, 530], [485, 590], [490, 532]], 10), await draw([[505, 532], [560, 532]], 10), await draw([[532, 532], [532, 592]], 10),
    ];
    const dashes = [];
    for (let i = 0; i < 4; i++) dashes.push(await draw([[300 - i * 15, 300 + i * 70], [292 - i * 15, 330 + i * 70]], 5));
    const all = [...balls, ...word, ...dashes];
    assert.ok(find(balls[0]).drawing.length > balls.length, 'these lie close enough to be taken for one drawing');
    for (const id of balls) assert.deepEqual(find(id).part, balls);
    for (const id of word) assert.deepEqual(find(id).part, word);
    for (const id of all) {
      const ids = find(id);
      assert.deepEqual(ids.mark, [id]);
      assert.ok(ids.mark.every((i) => ids.part.includes(i)) && ids.part.every((i) => ids.drawing.includes(i)));
    }

    // The frames, and a report about just that much
    const { sizes, bbox } = await get(`/api/strokes/${balls[0]}/outline`);
    assert.deepEqual(sizes.map((s) => s.size), ['mark', 'part', 'drawing']);
    assert.deepEqual(sizes[2].bbox, bbox, 'older pages get the whole of it');
    assert.ok(sizes[1].bbox.maxy < 500 && sizes[1].bbox.minx > 450);
    assert.equal((await post('/api/reports', { strokeId: balls[0], reason: 'nudity', size: 'part' })).status, 201);
    const marks = () => app.dbCtx.db.prepare('SELECT stroke_id FROM drawing_report_marks ORDER BY stroke_id').all().map((r) => r.stroke_id);
    assert.deepEqual(marks(), balls);
    assert.equal((await post('/api/reports', { strokeId: balls[0], reason: 'nudity', size: 'everything' })).status, 400);
  });
});

test('a figure keeps what lies inside it, and the painted ground below belongs to neither', async () => {
  await sheet(async ({ draw, find }) => {
    const ground = await draw([[0, 500], [1000, 500]], 400);
    const face = [await draw(arc(500, 500, 30), 4), await draw([[490, 490], [491, 491]], 4), await draw([[510, 490], [511, 491]], 4), await draw(arc(500, 505, 12, 0.1, 0.9), 4)];
    const cup = [await draw(arc(660, 500, 30, 0, 1), 4), await draw([[630, 495], [690, 495]], 4)];
    for (const id of face) assert.deepEqual(find(id).part, face);
    for (const id of cup) assert.deepEqual(find(id).part, cup);
    assert.deepEqual(find(ground).part, [ground]);
  });
});

test('marks in the air are told apart too', async () => {
  await sheet(async ({ draw, find }) => {
    const air = { face: 'cube-space', view: { r: [0, 0, 0, 1], d: 400 } };
    const cross = [await draw([[0, 0], [100, 100]], 4, air), await draw([[0, 100], [100, 0]], 4, air)];
    const beside = await draw([[150, 0], [150, 100]], 4, air);
    assert.deepEqual(find(cross[0]).part, cross);
    assert.deepEqual(find(beside).part, [beside]);
    assert.equal(find(beside).drawing.length, 3);
  });
});

test('a crowded scribble is answered quickly', async () => {
  await sheet(async ({ app, draw, find }) => {
    const first = await draw(arc(500, 500, 200), 3);
    const row = app.dbCtx.db.prepare('SELECT * FROM strokes WHERE id = ?').get(first);
    const box = app.dbCtx.db.prepare('SELECT * FROM strokes_rt WHERE id = ?').get(first);
    const cols = Object.keys(row);
    const add = app.dbCtx.db.prepare(`INSERT INTO strokes (${cols}) VALUES (${cols.map(() => '?')})`);
    const addBox = app.dbCtx.db.prepare('INSERT INTO strokes_rt (id, minx, maxx, miny, maxy, canvas_id) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 1; i < 1500; i++) {
      const id = first + i, dx = i * 30;
      add.run(...cols.map((c) => (c === 'id' ? id : c === 'ox' ? row.ox + dx : row[c])));
      addBox.run(id, box.minx + dx, box.maxx + dx, box.miny, box.maxy, box.canvas_id);
    }
    const t0 = performance.now();
    assert.equal(find(first).part.length, 1500);
    const ms = performance.now() - t0;
    assert.ok(ms < 1500, `${ms} ms`);
  });
});
