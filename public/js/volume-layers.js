// The pictures on the walls of the volume. For every face the strokes around the middle of the view are
// loaded, sorted into sheets of glass by how far they reach (volume-math.js), and painted onto one small
// see-through bitmap per sheet, a few milliseconds per frame. An old picture stays until the new one is done.

import { getShape } from '../shared/space-layout.js';
import { sortIntoSheets } from '../shared/volume-math.js';
import { paintOrder } from './depth-echoes.js';
import { decodeFaceStroke } from './face-textures.js';
import { fetchFaceBatch } from './net.js';
import { decodeStrokePoints, drawStrokeIntoRect } from './stroke-store.js';

const Z_STEP = 0.5; // the view may zoom this far before a picture is made again
const MOVE = 0.15; // and move this part of a wall
const SPARE = 1.15; // so much more than a wall is loaded and painted, so that moving shows no gaps
const SAMPLE = 48; // points looked at to see how far a stroke reaches
const MAX_SIDE = 2048;
const MAX_BYTES = 72 * 1024 * 1024;
const PER_CHECK = 12;
const RETRY_MS = 1200;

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

export function createVolumeLayers({ solidState, getFilter, onDirty, fetchBatch = fetchFaceBatch, makeCanvas = null }) {
  const faces = new Map(); // `${name}:${face}` -> { shown, next, used }
  let retryAt = 0;
  let bytes = 0;
  let probe = null;
  let asked = 1;
  const newCanvas = makeCanvas || ((w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }));

  const free = (set) => {
    for (const sheet of (set && set.sheets) || []) { if (sheet.canvas) { bytes -= sheet.bytes; sheet.canvas.width = 0; sheet.canvas = null; } }
  };
  const hidden = (s) => {
    const { hideFlagged, maxTimeMs } = getFilter();
    return (hideFlagged && s.f > 0) || (maxTimeMs != null && s.t != null && s.t > maxTimeMs);
  };

  // Good enough for a look at `at`? { x, y, z, half, crop, scale }: middle, zoom and how far the walls reach on
  // the canvas, what never comes into sight, and how many pixels of the bitmap one pixel at zoom z gets.
  // `still`: nothing moves, so the picture can be exact.
  const fits = (set, sid, at) => set && set.sid === sid && !set.stale && Math.abs(set.z - at.z) <= (at.still ? 0.1 : Z_STEP)
    && Math.hypot(set.x - at.x, set.y - at.y) <= at.half * (at.still ? 0.02 : MOVE) && set.half >= at.half * 0.92 && set.half <= at.half * 2.6
    && set.scale * 2 ** (set.z - at.z) >= at.scale * 0.62;
  const spanOf = (name, face, at) => Math.min(at.crop, at.half * SPARE * getShape(name).faces[face].poly.reduce((m, [u, v]) => Math.max(m, Math.abs(u), Math.abs(v)), 1));
  const covers = (data, at, span) => Math.abs(data.z - at.z) <= Z_STEP && data.half - Math.max(Math.abs(data.x - at.x), Math.abs(data.y - at.y)) >= span * 0.86;

  function begin(entry, name, face, sid, at) {
    const old = entry.next || entry.shown;
    free(entry.next);
    const span = spanOf(name, face, at);
    const data = old && old.data && old.sid === sid && !old.data.stale && covers(old.data, at, span) ? old.data : null;
    entry.next = { ...at, sid, name, face, span, data, sheets: null, made: 0, stale: false };
    if (!data && sid == null) entry.next.data = { x: at.x, y: at.y, z: at.z, half: span, strokes: [] };
    return entry.next;
  }

  function load(sets) {
    if (sets.length === 0 || performance.now() < retryAt) return;
    const byKey = new Map();
    const items = sets.map((set) => {
      const key = asked++;
      byKey.set(key, set);
      set.loading = true;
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
        set.loading = false;
        const strokes = [];
        for (const raw of (tile && tile.strokes) || []) { try { strokes.push(decodeFaceStroke(raw)); } catch { /* damaged stroke */ } }
        set.data = { x: set.x, y: set.y, z: set.z, half: set.span, strokes };
        for (const [type, p] of set.late) change(set.data, type, p);
      }
      for (const set of byKey.values()) { set.loading = false; set.data = { x: set.x, y: set.y, z: set.z, half: set.span, strokes: [] }; } // sheet is gone
      onDirty();
    }).catch(failed);
  }

  // Decides what goes onto which sheet and how big its bitmap is.
  function sort(set) {
    const face = getShape(set.name).faces[set.face];
    const zoom = 2 ** set.z;
    const { half } = set;
    const box = face.poly.reduce((b, [u, v]) => [Math.min(b[0], u), Math.max(b[1], u), Math.min(b[2], v), Math.max(b[3], v)], [0, 0, 0, 0]).map((v) => Math.max(-set.crop, Math.min(set.crop, v * half * SPARE)));
    const items = [];
    const tileZ = Math.max(-12, Math.min(12, Math.floor(set.z + 0.62))); // as the tiles of the flat canvas
    // Huge strokes make room for the finer art below them here too
    for (const s of paintOrder(set.data.strokes.filter((k) => !hidden(k)), tileZ)) {
      const b = s._bbox;
      const rel = { minx: b.minx - set.x, maxx: b.maxx - set.x, miny: b.miny - set.y, maxy: b.maxy - set.y };
      if (rel.maxx < box[0] || rel.minx > box[1] || rel.maxy < box[2] || rel.miny > box[3]) continue;
      items.push({ s, box: rel, z: -3 - Math.log2(s.q), pts: outlineOf(s, set.x, set.y), w: (s.opacity ?? 1) > 0.6 ? s.width : 0 }); // q = 1 / (8 * zoom)
    }
    // What reaches a bit past the walls keeps its own sheet, so nothing jumps when the view moves out.
    set.sheets = sortIntoSheets(items, face, half * 1.6, set.most).map(({ reach, items: list }) => {
      const r = list.reduce((a, { box: b }) => [Math.min(a[0], b.minx), Math.max(a[1], b.maxx), Math.min(a[2], b.miny), Math.max(a[3], b.maxy)], [Infinity, -Infinity, Infinity, -Infinity]);
      const x0 = Math.max(box[0], r[0]), x1 = Math.min(box[1], r[1]), y0 = Math.max(box[2], r[2]), y1 = Math.min(box[3], r[3]);
      const px = Math.min(set.scale * zoom, MAX_SIDE / Math.max(x1 - x0, y1 - y0));
      return { reach, list: list.map(({ s }) => s), x: x0, y: y0, w: x1 - x0, h: y1 - y0, px, canvas: null, ctx: null, at: 0 };
    }).reverse(); // the wall first: what is smaller lies on top, like on the flat canvas
    set.made = 0;
  }

  // Paints on; true when the set is finished.
  function step(set, deadline) {
    if (!set.sheets) { sort(set); if (performance.now() >= deadline && set.sheets.length > 0) return false; }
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
      set.made++;
      if (performance.now() >= deadline && set.made < set.sheets.length) return false;
    }
    return true;
  }

  function change(data, type, p) {
    if (type === 'remove') { const gone = new Set(p.ids); data.strokes = data.strokes.filter((s) => !gone.has(s.id)); return; }
    if (type === 'flags') { const f = new Map(p.updates.map((u) => [u.id, u.f || 0])); for (const s of data.strokes) if (f.has(s.id)) s.f = f.get(s.id); return; }
    const have = new Set(data.strokes.map((s) => s.id));
    for (const raw of type === 'stroke' ? [p.stroke] : p.strokes) {
      if (!raw || have.has(raw.id)) continue;
      try { data.strokes.push(decodeFaceStroke(raw)); } catch { /* damaged stroke */ }
    }
  }

  function again(match, drop = false) {
    for (const entry of faces.values()) {
      for (const which of ['shown', 'next']) {
        const set = entry[which];
        if (!set || set.loading || !match(set)) continue;
        set.stale = true;
        if (drop && which === 'shown') { free(set); set.sheets = []; } // may show what must not be seen any more
      }
    }
    onDirty();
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
      for (const face of list) {
        const key = keyOf(face);
        let entry = faces.get(key);
        if (!entry) faces.set(key, entry = { shown: null, next: null, used: 0 });
        entry.used = now;
        const sid = solidState.sheetIdFor(name, face);
        if (fits(entry.shown, sid, at)) { free(entry.next); entry.next = null; continue; }
        const set = fits(entry.next, sid, at) ? entry.next : begin(entry, name, face, sid, { ...at, fine: face === fine || list.length <= 6, most });
        if (set.data) todo.push(entry); else if (!set.loading) wanting.push(set);
      }
      load(wanting);
      todo.sort((a, b) => Number(b.next.face === fine) - Number(a.next.face === fine));
      for (const entry of todo) {
        if (performance.now() >= deadline) break;
        if (!step(entry.next, deadline)) break;
        const old = entry.shown;
        entry.shown = entry.next;
        entry.shown.since = old && old.sheets && old.sheets.length > 0 ? 0 : now;
        entry.next = null;
        free(old);
      }
      if (bytes > MAX_BYTES) {
        for (const [key, entry] of [...faces].sort((a, b) => a[1].used - b[1].used)) {
          if (bytes <= MAX_BYTES || entry.used === now) break;
          free(entry.shown);
          free(entry.next);
          faces.delete(key);
        }
      }
      return list.some((face) => faces.get(keyOf(face)).next);
    },
    // Strokes that are on the page already spare the way to the server.
    give(name, face, at, strokes) {
      const sid = solidState.sheetIdFor(name, face);
      if (sid == null) return;
      const list = strokes.filter((s) => Number.isInteger(s.id));
      for (const s of list) if (!s._relPts && !s._pts) decodeStrokePoints(s);
      const key = `${name}:${face}`;
      const entry = faces.get(key) || { shown: null, next: null, used: 0 };
      faces.set(key, entry);
      if (fits(entry.shown, sid, at)) return;
      const set = begin(entry, name, face, sid, { ...at, fine: true, most: 4 });
      set.data = { x: at.x, y: at.y, z: at.z, half: set.span, strokes: list };
    },
    get: (name, face, tag = '') => faces.get(`${tag}${name}:${face}`)?.shown || null,
    ready(name, face, at) { const e = faces.get(`${name}:${face}`); return Boolean(e && fits(e.shown, solidState.sheetIdFor(name, face), at)); },
    refresh(hide = false) { again(() => true, hide); },
    onLiveEvent(type, sid, p) {
      let hit = false;
      for (const { shown, next } of faces.values()) {
        for (const set of [shown, next]) {
          if (!set || set.sid !== sid) continue;
          hit = true;
          if (set.loading) set.late.push([type, p]);
          if (set.data && !(next && set === next && shown && shown.data === next.data)) change(set.data, type, p);
        }
      }
      if (hit) again((set) => set.sid === sid, type === 'remove' || (type === 'flags' && getFilter().hideFlagged));
    },
    // After a lost connection the strokes are asked for again.
    markStale() { for (const e of faces.values()) for (const set of [e.shown, e.next]) if (set && set.data) set.data.stale = true; again(() => true); },
    clear() { for (const e of faces.values()) { free(e.shown); free(e.next); } faces.clear(); },
    get bytes() { return bytes; },
  };
}
