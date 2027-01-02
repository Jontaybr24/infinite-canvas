// The pictures on the walls of the volume. For every face the strokes around the middle of the view are
// loaded, sorted into sheets of glass by how far they reach (volume-math.js), and painted onto one small
// see-through bitmap per sheet, a few milliseconds per frame. An old picture stays until the new one is done.
// Finished bitmaps move to the graphics card when there is one (volume-gl.js).

import { getShape } from '../shared/space-layout.js';
import { outerReach, sortIntoSheets, splitByLevel } from '../shared/volume-math.js';
import { paintOrder } from './depth-echoes.js';
import { decodeFaceStroke } from './face-textures.js';
import { fetchFaceBatch } from './net.js';
import { decodeStrokePoints, drawStrokeIntoRect } from './stroke-store.js';

const Z_STEP = 0.5; // the view may zoom this far before a picture is made again
const MOVE = 0.15; // and move this part of a wall
const SPARE = 1.15; // so much more than a wall is loaded and painted, so that moving shows no gaps. The open volume asks for more
const LEVELS = 4; // sheets on the wall itself, by the zoom their drawings were made at
const SAMPLE = 48; // points looked at to see how far a stroke reaches
const MAX_SIDE = 2048;
const MAX_BYTES = 72 * 1024 * 1024;
const FINE_BYTES = 24 * 1024 * 1024; // of these for the face in front, the others share the rest
const IN_USE_MS = 150; // looked at so recently that it is still needed
const PER_CHECK = 12;
const SORT_CHECK = 64;
const RETRY_MS = 1200;
const ASK_MS = 150; // a view that races past asks the server no more often than this

function outlineOf(s, x, y) {
  const rel = s._relPts;
  const n = rel ? s._ptCount : s._pts.length;
  const step = Math.max(1, Math.ceil(n / SAMPLE));
  const pts = [];
  const add = (i) => (rel ? pts.push(s.ox + rel[i * 3] - x, s.oy + rel[i * 3 + 1] - y) : pts.push(s._pts[i].x - x, s._pts[i].y - y));
  for (let i = 0; i < n - 1; i += step) add(i);
  add(n - 1);
  return pts;
}

export function createVolumeLayers({ solidState, getFilter, onDirty, fetchBatch = fetchFaceBatch, makeCanvas = null, painter = () => null }) {
  const faces = new Map(); // `${name}:${face}` -> { shown, next, used }
  let retryAt = 0;
  let bytes = 0;
  let probe = null;
  let asked = 1;
  const newCanvas = makeCanvas || ((w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }));

  const free = (set) => {
    for (const sheet of (set && set.sheets) || []) {
      if (!sheet.canvas && !sheet.tex) continue;
      bytes -= sheet.bytes;
      if (sheet.canvas) sheet.canvas.width = 0;
      if (sheet.tex) painter()?.drop(sheet.tex);
      sheet.canvas = sheet.tex = null;
    }
  };
  const hidden = (s) => {
    const { hideFlagged, maxTimeMs } = getFilter();
    return (hideFlagged && s.f > 0) || (maxTimeMs != null && s.t != null && s.t > maxTimeMs);
  };

  // Good enough for a look at `at`? { x, y, z, half, crop, scale }: middle, zoom and how far the walls reach on
  // the canvas, what never comes into sight, and how many pixels of the bitmap one pixel at zoom z gets.
  // `still`: nothing moves, so the picture can be exact. `body`: half the size of the open volume. `spare`: how far past the edges of a wall it goes.
  const fits = (set, sid, at, fine = false, name = set?.name) => set && (set.spare ?? 0) >= (at.spare ?? 0) && set.span >= spanOf(name, set.face, at) * 0.8 && set.sid === sid && !set.stale && (set.fine || !fine || !at.still) && Math.abs(set.z - at.z) <= (at.still ? 0.1 : Z_STEP)
    && Math.hypot(set.x - at.x, set.y - at.y) <= at.half * (at.still ? 0.02 : MOVE) && set.half >= at.half * 0.92 && set.half <= at.half * 2.6
    && set.scale * 2 ** (set.z - at.z) >= at.scale * 0.62;
  // Not what is needed any more, but closer than the old picture: made to the end, or a long move would show
  // nothing new until it is over, and ask the server for every bit of the way.
  const near = (set, at) => Math.abs(set.z - at.z) <= 1.5 && Math.hypot(set.x - at.x, set.y - at.y) <= at.half;
  const helps = (set, sid, at) => set && set.sid === sid && !set.stale && near(set, at) && set.half * 2 ** (set.z - at.z) >= at.half * 0.92;
  const spanOf = (name, face, at) => Math.min(at.crop, at.half * (at.spare ?? SPARE) * getShape(name).faces[face].poly.reduce((m, [u, v]) => Math.max(m, Math.abs(u), Math.abs(v)), 1));
  const covers = (data, at, span) => Math.abs(data.z - at.z) <= Z_STEP && Math.min(data.half, data.reach ?? Infinity) - Math.max(Math.abs(data.x - at.x), Math.abs(data.y - at.y)) >= span * 0.86;

  function begin(entry, name, face, sid, at) {
    const old = entry.next || entry.shown;
    free(entry.next);
    const span = spanOf(name, face, at);
    const data = old && old.data && old.sid === sid && !old.data.stale && (old.data.fine || !at.fine) && covers(old.data, at, span) ? old.data : null;
    entry.next = { ...at, sid, name, face, span, data, sheets: null, made: 0, read: 0, askedAt: -Infinity, stale: false };
    if (!data && sid == null) entry.next.data = dataOf(entry.next, []);
    return entry.next;
  }
  function dataOf({ x, y, z, span, fine }, strokes) { return { x, y, z, half: span, fine, strokes }; }

  function load(sets) {
    if (sets.length === 0 || performance.now() < retryAt) return;
    const byKey = new Map();
    const items = sets.map((set) => {
      const key = asked++;
      byKey.set(key, set);
      set.loading = true;
      set.askedAt = performance.now();
      set.late = [];
      return { cid: set.sid, x: set.x, y: set.y, span: set.span * 2, key, hero: set.fine };
    });
    const failed = () => {
      retryAt = performance.now() + RETRY_MS;
      for (const set of byKey.values()) set.loading = false;
      setTimeout(onDirty, RETRY_MS + 20);
    };
    fetchBatch(items).then((res) => {
      if (!res || !res.ok || !Array.isArray(res.data)) { failed(); return; }
      for (const { key, tile } of res.data) {
        const set = byKey.get(key);
        if (!set) continue;
        byKey.delete(key);
        set.raw = (tile && tile.strokes) || [];
      }
      for (const set of byKey.values()) set.raw = []; // sheet is gone
      onDirty();
    }).catch(failed);
  }

  // Thousands of strokes at once would hold up a frame. True when all are there.
  function unpack(set, deadline) {
    set.strokes ||= [];
    while (set.read < set.raw.length) {
      try { set.strokes.push(decodeFaceStroke(set.raw[set.read])); } catch { /* damaged stroke */ }
      if (++set.read % PER_CHECK === 0 && performance.now() >= deadline) return false;
    }
    set.data = dataOf(set, set.strokes);
    set.raw = set.strokes = null;
    set.loading = false;
    for (const [type, p] of set.late) change(set.data, type, p);
    return true;
  }

  // Decides what goes onto which sheet and how big its bitmap is. True when that is done.
  function sort(set, deadline) {
    const face = getShape(set.name).faces[set.face];
    const zoom = 2 ** set.z;
    const { half } = set;
    const box = face.poly.reduce((b, [u, v]) => [Math.min(b[0], u), Math.max(b[1], u), Math.min(b[2], v), Math.max(b[3], v)], [0, 0, 0, 0]).map((v) => Math.max(-set.crop, Math.min(set.crop, v * half * (set.spare ?? SPARE))));
    if (!set.order) {
      const tileZ = Math.max(-12, Math.min(12, Math.floor(set.z + 0.62))); // as the tiles of the flat canvas
      // Huge strokes make room for the finer art below them here too
      Object.assign(set, { order: paintOrder(set.data.strokes.filter((k) => !hidden(k)), tileZ), items: [], read: 0 });
    }
    const { items, order, read: from } = set;
    while (set.read < order.length) {
      if ((set.read - from) % SORT_CHECK === SORT_CHECK - 1 && performance.now() >= deadline) return false;
      const s = order[set.read++];
      const b = s._bbox;
      const rel = { minx: b.minx - set.x, maxx: b.maxx - set.x, miny: b.miny - set.y, maxy: b.maxy - set.y };
      if (rel.maxx < box[0] || rel.minx > box[1] || rel.maxy < box[2] || rel.miny > box[3]) continue;
      const pts = outlineOf(s, set.x, set.y);
      items.push({ s, box: rel, z: -3 - Math.log2(s.q), pts, reach: outerReach(face, pts), w: (s.opacity ?? 1) > 0.6 ? s.width : 0 }); // q = 1 / (8 * zoom)
    }
    if (from < order.length && performance.now() >= deadline) return false;
    // What reaches a bit past the walls keeps its own sheet, so nothing jumps when the view moves out.
    const sheets = sortIntoSheets(items, face, (set.body ?? half) * 1.6, set.most);
    if (sheets.length > 0 && sheets.at(-1).reach === Infinity) {
      const wall = sheets.pop();
      sheets.push(...splitByLevel(wall.items, Math.floor(set.z), LEVELS).reverse().map((s) => ({ ...s, reach: Infinity })));
    }
    set.sheets = sheets.map(({ reach, items: list, z }) => {
      const r = list.reduce((a, { box: b }) => [Math.min(a[0], b.minx), Math.max(a[1], b.maxx), Math.min(a[2], b.miny), Math.max(a[3], b.maxy)], [Infinity, -Infinity, Infinity, -Infinity]);
      const x0 = Math.max(box[0], r[0]), x1 = Math.min(box[1], r[1]), y0 = Math.max(box[2], r[2]), y1 = Math.min(box[3], r[3]);
      const px = Math.min(set.scale * zoom, MAX_SIDE / Math.max(x1 - x0, y1 - y0));
      return { reach, list: list.map(({ s }) => s), x: x0, y: y0, w: x1 - x0, h: y1 - y0, px, z, canvas: null, tex: null, ctx: null, at: 0 };
    }).reverse(); // the wall first: what is smaller lies on top, like on the flat canvas
    const need = set.sheets.reduce((sum, { w, h, px }) => sum + w * h * px * px * 4, 0);
    if (need > set.room) for (const sheet of set.sheets) sheet.px *= Math.sqrt(set.room / need);
    set.made = 0;
    set.order = set.items = null;
    return true;
  }

  // Paints on; true when the set is finished.
  function step(set, deadline) {
    if (set.raw && (!unpack(set, deadline) || performance.now() >= deadline)) return false;
    if (!set.sheets) { if (!sort(set, deadline)) return false; if (performance.now() >= deadline && set.sheets.length > 0) return false; }
    while (set.made < set.sheets.length) {
      const sheet = set.sheets[set.made];
      if (!sheet.canvas) {
        const w = Math.max(1, Math.ceil(sheet.w * sheet.px)), h = Math.max(1, Math.ceil(sheet.h * sheet.px));
        sheet.canvas = newCanvas(w, h);
        sheet.ctx = sheet.canvas.getContext('2d');
        sheet.bytes = w * h * 4;
        sheet.clip = { minx: 0, miny: 0, maxx: w, maxy: h };
        bytes += sheet.bytes;
      }
      while (sheet.at < sheet.list.length) {
        const end = Math.min(sheet.list.length, sheet.at + PER_CHECK);
        for (; sheet.at < end; sheet.at++) drawStrokeIntoRect(sheet.ctx, sheet.list[sheet.at], set.x + sheet.x, set.y + sheet.y, sheet.px, sheet.clip);
        // Browsers paint later, all in one go; reading one pixel makes them paint now, so the clock counts it.
        if (!probe) probe = newCanvas(1, 1).getContext('2d');
        probe.drawImage(sheet.canvas, 0, 0, 1, 1, 0, 0, 1, 1);
        if (performance.now() >= deadline) { if (sheet.at < sheet.list.length) return false; break; }
      }
      sheet.list = sheet.ctx = null;
      sheet.tex = painter()?.upload(sheet.canvas) || null;
      if (sheet.tex) { sheet.canvas.width = 0; sheet.canvas = null; }
      set.made++;
      if (performance.now() >= deadline && set.made < set.sheets.length) return false;
    }
    return true;
  }

  // True when it concerns something that is seen on this wall
  function change(data, type, p) {
    const count = data.strokes.length;
    if (type === 'remove') { const gone = new Set(p.ids); data.strokes = data.strokes.filter((s) => !gone.has(s.id)); return data.strokes.length < count; }
    if (type === 'flags') {
      const f = new Map(p.updates.map((u) => [u.id, u.f || 0]));
      let hit = false;
      for (const s of data.strokes) if (f.has(s.id)) { s.f = f.get(s.id); hit = true; }
      return hit;
    }
    const have = new Set(data.strokes.map((s) => s.id));
    for (const raw of type === 'stroke' ? [p.stroke] : p.strokes) {
      if (!raw || have.has(raw.id)) continue;
      try {
        const s = decodeFaceStroke(raw);
        const b = s._bbox;
        if (b.maxx > data.x - data.half && b.minx < data.x + data.half && b.maxy > data.y - data.half && b.miny < data.y + data.half) data.strokes.push(s);
      } catch { /* damaged stroke */ }
    }
    if (data.strokes.length === count) return false;
    data.strokes.sort((a, b) => a.id - b.id); // one that came back lies where it was
    return true;
  }

  // `drop`: may show what must not be seen any more
  function again({ shown, next }, drop) {
    if (shown) { shown.stale = true; if (drop) { free(shown); shown.sheets = []; } }
    // Finished first and made again then: with many changes in a row it would never get done
    if (next && !next.loading) { if (drop) next.stale = true; else next.redo = true; }
  }

  return {
    /**
     * Brings the faces `list` of a shape up to date for the view `at`; true while there is more to do.
     * `fine` is the face that gets more strokes than the others.
     */
    prepare(name, list, at, { fine = -1, budgetMs = 5, most = 4, tag = '' } = {}) {
      const now = performance.now();
      const deadline = now + budgetMs;
      const wanting = [];
      const todo = [];
      const keyOf = (face) => `${tag}${name}:${face}`;
      const roomOf = (face) => (face === fine || list.length < 2 ? FINE_BYTES : (MAX_BYTES - FINE_BYTES) / (list.length - 1));
      for (const face of list) {
        const key = keyOf(face);
        let entry = faces.get(key);
        if (!entry) faces.set(key, entry = { shown: null, next: null, used: 0 });
        entry.used = now;
        const sid = solidState.sheetIdFor(name, face);
        if (fits(entry.shown, sid, at, face === fine)) { free(entry.next); entry.next = null; continue; }
        const { next } = entry;
        if (next && next.sid === sid && now - next.askedAt < ASK_MS && !near(next, at)) continue;
        const set = helps(entry.next, sid, at) ? entry.next : begin(entry, name, face, sid, { ...at, fine: face === fine || list.length <= 6, most, room: roomOf(face) });
        if (set.data || set.raw) todo.push(entry); else if (!set.loading) wanting.push(set);
      }
      load(wanting);
      todo.sort((a, b) => Number(b.next.face === fine) - Number(a.next.face === fine));
      for (const entry of todo) {
        if (entry !== todo[0] && performance.now() >= deadline) break; // each frame gets on a bit
        if (!step(entry.next, deadline)) break;
        const old = entry.shown;
        entry.shown = entry.next;
        entry.shown.since = old && old.sheets && old.sheets.length > 0 ? 0 : now;
        entry.shown.stale = Boolean(entry.shown.redo);
        entry.next = null;
        free(old);
      }
      if (bytes > MAX_BYTES) {
        for (const [key, entry] of [...faces].sort((a, b) => a[1].used - b[1].used)) {
          if (bytes <= MAX_BYTES || entry.used > now - IN_USE_MS) break;
          free(entry.shown);
          free(entry.next);
          faces.delete(key);
        }
      }
      return list.some((face) => { const e = faces.get(keyOf(face)); return e.next || !fits(e.shown, solidState.sheetIdFor(name, face), at, face === fine); });
    },
    // Strokes that are on the page already spare the way to the server.
    // `reach`: how far around the middle of `at` they are all there; for more, the server is asked.
    give(name, face, at, strokes, most = 4, reach = Infinity) {
      const sid = solidState.sheetIdFor(name, face);
      if (sid == null) return;
      const list = strokes.filter((s) => Number.isInteger(s.id));
      for (const s of list) if (!s._relPts && !s._pts) decodeStrokePoints(s);
      const key = `${name}:${face}`;
      const entry = faces.get(key) || { shown: null, next: null, used: 0 };
      faces.set(key, entry);
      if (fits(entry.shown, sid, at)) return;
      const set = begin(entry, name, face, sid, { ...at, fine: true, most, room: FINE_BYTES });
      set.data = { ...dataOf(set, list), reach };
    },
    // Never the picture of another canvas that had this place before
    get(name, face, tag = '') { const set = faces.get(`${tag}${name}:${face}`)?.shown; return set && set.sid === solidState.sheetIdFor(name, face) ? set : null; },
    ready(name, face, at, tag = '') { const e = faces.get(`${tag}${name}:${face}`); return Boolean(e && fits(e.shown, solidState.sheetIdFor(name, face), at)); },
    refresh(hide = false) { for (const e of faces.values()) again(e, hide); onDirty(); },
    onLiveEvent(type, sid, p) {
      const drop = type === 'remove' || (type === 'flags' && getFilter().hideFlagged && p.updates.some((u) => u.f > 0));
      let any = false;
      for (const entry of faces.values()) {
        const sets = [entry.shown, entry.next].filter((set) => set && set.sid === sid);
        for (const set of sets) if (set.loading) set.late.push([type, p]);
        const data = new Set(sets.map((set) => set.data).filter(Boolean)); // both may share it
        let hit = false;
        for (const d of data) if (change(d, type, p)) hit = true;
        if (hit) { again(entry, drop); any = true; }
      }
      if (any) onDirty();
    },
    // After a lost connection the strokes are asked for again.
    markStale() { for (const e of faces.values()) for (const set of [e.shown, e.next]) if (set && set.data) set.data.stale = true; this.refresh(); },
    clear() { for (const e of faces.values()) { free(e.shown); free(e.next); } faces.clear(); },
    get bytes() { return bytes; },
  };
}
