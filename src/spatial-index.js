// Every sheet that is in use, held in memory: which strokes a tile, a view or a face shows, and the
// finished answers. Adding, removing and hiding strokes change it in place; nothing is ever rebuilt.

import { createOuterLayers } from './outer.js';
import { flagCodeFromRow } from './safety.js';
import { LOD_MAX_SCREEN_PX } from './stroke-lod.js';
import { findEchoes } from './echoes.js';
import { createGrid, gridAdd, nextSeenStamp, visitTierBox } from './spatial-grid.js';
import {
  createPack, encodePacked, encodeTiles, findStroke, hasTiny, pushStroke, tinyBytes,
} from './stroke-pack.js';

const MAX_STROKES = 500_000; // about 100 MB
const MAX_SHEETS = 64;
const MAX_ANSWER_BYTES = 48 * 1024 * 1024;
const LOAD_STEP = 500; // rows read before other visitors get a turn
const WARM_MS = 4;
const SMALL_SHEET = 2048;
const pause = () => new Promise((resolve) => { setImmediate(resolve); });

// Keeps the `need` largest strokes of `list` (equal sizes: the older ones), in no special order.
function keepLargest(list, need, extent) {
  const v = new Float32Array(list.length);
  for (let k = 0; k < v.length; k++) v[k] = extent[list[k]];
  let lo = 0;
  let hi = v.length - 1;
  const target = need - 1;
  while (lo < hi) {
    const pivot = v[(lo + hi) >>> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (v[i] > pivot) i++;
      while (v[j] < pivot) j--;
      if (i <= j) { const t = v[i]; v[i] = v[j]; v[j] = t; i++; j--; }
    }
    if (target <= j) hi = j;
    else if (target >= i) lo = i;
    else break;
  }
  const limit = v[target];
  const out = [];
  const ties = [];
  for (let k = 0; k < list.length; k++) {
    const e = extent[list[k]];
    if (e > limit) out.push(list[k]);
    else if (e === limit) ties.push(list[k]);
  }
  ties.sort((a, b) => a - b);
  for (let k = 0; out.length < need; k++) out.push(ties[k]);
  return out;
}

export function createSpatialManager(db, stmts) {
  const packs = new Map(); // least recently used first
  const loading = new Map(); // sheet id -> { pack, promise }
  const answers = new Map();
  let answerBytes = 0;
  let strokesHeld = 0;
  let totalBuilds = 0;
  const buildsByCanvas = new Map();
  const outer = createOuterLayers(db);
  let stopped = false;

  function drop(id) {
    const p = packs.get(id);
    if (!p) return;
    packs.delete(id);
    strokesHeld -= p.n;
  }

  function addRows(p, rows) {
    for (const r of rows) gridAdd(p.grid, p, pushStroke(p, r, r, flagCodeFromRow(r), r.pts));
  }

  function newPack(canvas) {
    const p = createPack(canvas.id, Number(canvas.stroke_count || 0) + 256);
    p.grid = createGrid(p.cap);
    return p;
  }

  function install(p, canvas) {
    p.count = canvas.stroke_count;
    p.rev = canvas.rev;
    drop(canvas.id);
    packs.set(canvas.id, p);
    strokesHeld += p.n;
    totalBuilds += 1;
    buildsByCanvas.set(canvas.id, (buildsByCanvas.get(canvas.id) || 0) + 1);
    for (const id of packs.keys()) {
      if (id === canvas.id || (strokesHeld <= MAX_STROKES && packs.size <= MAX_SHEETS)) break;
      drop(id);
    }
    return p;
  }

  function loadNow(canvas) {
    const p = newPack(canvas);
    for (let last = 0; ;) {
      const rows = stmts.loadSheetChunk.all(canvas.id, last, 5000);
      addRows(p, rows);
      if (rows.length < 5000) return install(p, canvas);
      last = rows[rows.length - 1].id;
    }
  }

  const isFresh = (p, canvas) => Boolean(p) && p.count === canvas.stroke_count;

  function getPack(canvas) {
    const p = packs.get(canvas.id);
    if (!isFresh(p, canvas)) return loadNow(canvas);
    if (p.rev !== canvas.rev) {
      // Closed, or strokes were hidden or shown by another path: only the flags can differ.
      p.flag.fill(0, 0, p.n);
      for (const r of stmts.listSheetFlags.all(canvas.id)) {
        const i = findStroke(p, r.id);
        if (i >= 0) p.flag[i] = flagCodeFromRow(r);
      }
      p.rev = canvas.rev;
    }
    packs.delete(canvas.id);
    packs.set(canvas.id, p);
    return p;
  }

  // Loads a sheet in small steps so nobody else has to wait. Returns null when it is in memory already.
  function ready(canvas) {
    if (!canvas || isFresh(packs.get(canvas.id), canvas)) return null;
    const busy = loading.get(canvas.id);
    if (busy) return busy.promise;
    const job = { pack: newPack(canvas), promise: null };
    loading.set(canvas.id, job);
    job.promise = (async () => {
      try {
        for (let last = 0; !stopped;) {
          const rows = stmts.loadSheetChunk.all(canvas.id, last, LOAD_STEP);
          addRows(job.pack, rows);
          if (rows.length < LOAD_STEP) {
            // Read and installed in one go, so no stroke can slip in between
            const now = stmts.getCanvasById.get(canvas.id);
            if (now) install(job.pack, now);
            return;
          }
          last = rows[rows.length - 1].id;
          await pause();
        }
      } finally {
        loading.delete(canvas.id);
      }
    })();
    return job.promise;
  }

  // Loads a sheet and works out in advance what wide views need.
  async function prewarmCanvas(canvas) {
    await ready(canvas);
    const p = packs.get(canvas.id);
    let until = performance.now() + WARM_MS;
    for (let i = 0; p && i < p.n; i++) {
      hasTiny(p, i);
      if (!p.removed[i]) findCover(p, i);
      if ((i & 31) === 0 && performance.now() > until) {
        await pause();
        if (stopped || packs.get(canvas.id) !== p) return null;
        until = performance.now() + WARM_MS;
      }
    }
    return p ?? null;
  }

  // ---- changes ----

  function forgetAnswers(canvasId, box) {
    for (const [k, e] of answers) {
      if (e.cid !== canvasId) continue;
      if (!box || (e.maxx >= box.minx && e.minx <= box.maxx && e.maxy >= box.miny && e.miny <= box.maxy)) {
        answers.delete(k);
        answerBytes -= e.bytes;
      }
    }
  }

  function onAddStroke(canvasId, stroke, bbox, sheet) {
    outer.note(canvasId, stroke);
    forgetAnswers(canvasId, bbox);
    const p = packs.get(canvasId);
    if (!p) return; // a sheet being loaded reads the new stroke from the database
    if (p.n > 0 && stroke.id <= p.ids[p.n - 1]) { drop(canvasId); return; }
    const row = { ...stroke, created_at: stroke.t, extent: Math.max(bbox.maxx - bbox.minx, bbox.maxy - bbox.miny) };
    gridAdd(p.grid, p, pushStroke(p, row, bbox, stroke.f || 0, Buffer.from(stroke.pts, 'base64')));
    strokesHeld += 1;
    p.count = sheet.strokeCount;
    p.rev = sheet.rev ?? p.rev;
    // Covers stay valid: they describe older strokes underneath, and a new stroke is the newest of all.
  }

  // The cover of larger, newer strokes above stroke `i` may have come from it.
  function forgetCovers(p, i) {
    const stamp = nextSeenStamp(p.grid);
    for (const grp of p.grid.tiers) {
      if (grp.maxQ < p.q[i] * 2) continue;
      visitTierBox(p.grid, grp, stamp, p.minx[i], p.maxx[i], p.miny[i], p.maxy[i], (m) => {
        if (m > i) p.coverState[m] = 0;
        return true;
      });
    }
  }

  function setRemoved(canvasId, ids, removed, sheet, flags = null) {
    const p = packs.get(canvasId);
    for (const pack of [p, loading.get(canvasId)?.pack]) {
      if (!pack) continue;
      for (const id of ids) {
        const i = findStroke(pack, id);
        if (i < 0) continue;
        pack.removed[i] = removed;
        if (flags) pack.flag[i] = flags.get(id) || 0; // may have been forgotten while it was removed
        forgetCovers(pack, i);
      }
    }
    if (p && sheet) {
      p.count = sheet.strokeCount;
      p.rev = sheet.rev ?? p.rev + 1;
    }
  }

  function onRemoveStrokes(canvasId, ids, bboxes, sheet) {
    outer.changed(canvasId, ids);
    if (bboxes && bboxes.length > 0) for (const b of bboxes) forgetAnswers(canvasId, b);
    else forgetAnswers(canvasId, null);
    setRemoved(canvasId, ids, 1, sheet);
  }

  function onRestoreStrokes(canvasId, items, sheet) {
    outer.changed(canvasId, items.map((it) => it.stroke.id));
    forgetAnswers(canvasId, null);
    setRemoved(canvasId, items.map((it) => it.stroke.id), 0, sheet, new Map(items.map((it) => [it.stroke.id, it.stroke.f])));
    if (!sheet) drop(canvasId);
  }

  function onFlagsUpdated(canvasId, changes, newRev) {
    if (!changes || changes.length === 0) return;
    outer.changed(canvasId, changes.map((c) => c.id));
    const p = packs.get(canvasId);
    for (const c of changes) {
      if (c.bbox) forgetAnswers(canvasId, c.bbox);
      for (const pack of [p, loading.get(canvasId)?.pack]) {
        const i = pack ? findStroke(pack, c.id) : -1;
        if (i >= 0) pack.flag[i] = c.f || 0;
      }
    }
    if (p && Number.isInteger(newRev)) p.rev = newRev;
  }

  // ---- questions ----

  // The finest art hidden under stroke `m`. Sent with every stroke that has any, at every zoom: the
  // page needs it to treat that stroke alike in all tiles, also in tiles it cuts out of larger ones.
  function findCover(p, m) {
    if (p.coverState[m] !== 0) return;
    const maxFineQ = p.q[m] * 0.5;
    p.coverState[m] = 1;
    if (maxFineQ < p.minQ) return;
    const { minx, maxx, miny, maxy, q, luma, removed, grid } = p;
    const bx0 = minx[m], bx1 = maxx[m], by0 = miny[m], by1 = maxy[m];
    let minFineQ = Infinity;
    let lumaSum = 0;
    let count = 0;
    let checked = 0;
    const inspect = (i) => {
      if (++checked > 256) return false;
      if (i >= m || q[i] > maxFineQ || removed[i]) return true;
      if (maxx[i] < bx0 || minx[i] > bx1 || maxy[i] < by0 || miny[i] > by1) return true;
      if (q[i] < minFineQ) minFineQ = q[i];
      lumaSum += luma[i];
      count++;
      return count < 32;
    };
    const stamp = nextSeenStamp(grid);
    for (let ti = grid.tiers.length - 1; ti >= 0 && checked <= 256 && count < 32; ti--) {
      const grp = grid.tiers[ti];
      if (grp.minQ > maxFineQ) continue;
      visitTierBox(grid, grp, stamp, bx0, bx1, by0, by1, inspect, { sampleOk: true });
    }
    if (count === 0) return;
    p.coverState[m] = 2;
    p.coverZ[m] = Number(Math.log2(1 / (8 * minFineQ)).toFixed(2));
    p.coverL[m] = Number(((lumaSum / count) / 255).toFixed(3));
  }

  // For every box: the up to `maxPer` largest strokes of at least `minExtent`, in id order, and up to
  // `hiddenCap` of the smaller ones. No box can use up the room of another.
  function select(p, areas, minExtent, maxPer, hiddenCap) {
    const { minx, maxx, miny, maxy, extent, removed, grid } = p;
    const boxes = areas.map((a) => ({ ...a, vis: [], found: [], hidden: [], overflow: false, hasHidden: false, moreHidden: false }));
    const stamp = nextSeenStamp(grid);
    for (const grp of grid.tiers) {
      const wantVis = grp.maxExt >= minExtent ? boxes.filter((b) => !b.overflow && b.vis.length < maxPer) : [];
      const wantHid = hiddenCap > 0 && grp.minExt < minExtent
        ? boxes.filter((b) => !b.moreHidden && b.hidden.length < hiddenCap) : [];
      if (wantVis.length === 0 && wantHid.length === 0) continue;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const list of [wantVis, wantHid]) {
        for (const b of list) {
          if (b.x0 < x0) x0 = b.x0;
          if (b.x1 > x1) x1 = b.x1;
          if (b.y0 < y0) y0 = b.y0;
          if (b.y1 > y1) y1 = b.y1;
        }
      }
      visitTierBox(grid, grp, stamp, x0, x1, y0, y1, (i) => {
        const sx0 = minx[i], sx1 = maxx[i], sy0 = miny[i], sy1 = maxy[i];
        if (sx1 < x0 || sx0 > x1 || sy1 < y0 || sy0 > y1 || removed[i]) return true;
        const visible = extent[i] >= minExtent;
        const list = visible ? wantVis : wantHid;
        for (let t = 0; t < list.length; t++) {
          const b = list[t];
          if (sx1 < b.x0 || sx0 > b.x1 || sy1 < b.y0 || sy0 > b.y1) continue;
          if (visible) {
            b.found.push(i);
          } else {
            b.hasHidden = true;
            if (b.hidden.length < hiddenCap) b.hidden.push(i);
          }
        }
        return true;
      }, {
        sampleOk: wantVis.length === 0,
        onSaturatedCell(cx0, cx1, cy0, cy1) {
          for (const b of wantHid) if (cx1 >= b.x0 && cx0 <= b.x1 && cy1 >= b.y0 && cy0 <= b.y1) b.moreHidden = true;
        },
      });
      for (const b of wantVis) {
        const room = maxPer - b.vis.length;
        if (b.found.length > room) {
          b.found = keepLargest(b.found, room, extent);
          b.overflow = true;
        }
        for (let k = 0; k < b.found.length; k++) b.vis.push(b.found[k]);
        b.found.length = 0;
      }
    }
    for (const b of boxes) b.vis = Int32Array.from(b.vis).sort();
    return boxes;
  }

  const whole = (b, maxPer) => !b.overflow && !b.hasHidden && !b.moreHidden && b.vis.length < maxPer;

  // All tiles of a view in one answer, each stroke once (decodeDeduplicatedTileBatch reads it)
  function tileBatch(canvas, z, coords, limits) {
    const p = getPack(canvas);
    const scale = 2 ** z;
    const tw = limits.TILE_PX / scale;
    const maxPer = limits.TILE_MAX_STROKES;
    const areas = coords.map(({ x, y }) => ({ x, y, x0: x * tw, x1: (x + 1) * tw, y0: y * tw, y1: (y + 1) * tw }));
    const boxes = select(p, areas, limits.TILE_MIN_EXTENT_PX / scale, maxPer, 32);

    const { mark, pos } = p;
    const stamp = ++p.stamp;
    const union = [];
    for (const b of boxes) {
      for (let j = 0; j < b.vis.length; j++) {
        const i = b.vis[j];
        if (mark[i] === stamp) continue;
        mark[i] = stamp;
        union.push(i);
      }
    }
    const sel = Int32Array.from(union).sort();
    for (let k = 0; k < sel.length; k++) {
      pos[sel[k]] = k;
      findCover(p, sel[k]);
    }
    const { bytes, kinds } = encodePacked(p, sel, { rev: canvas.rev, tinyBelow: LOD_MAX_SCREEN_PX / scale });
    const tiles = boxes.map((b) => {
      const list = new Uint16Array(b.vis.length);
      let complete = whole(b, maxPer);
      for (let j = 0; j < list.length; j++) {
        list[j] = pos[b.vis[j]];
        // A tile holding reduced shapes must not be reused to build closer-up tiles.
        if (kinds[list[j]] !== 0) complete = false;
      }
      return { x: b.x, y: b.y, list, complete, echoes: findEchoes(p, b.vis, b.hidden, z, tw, b.x0, b.y0) };
    });
    return encodeTiles(bytes, tiles);
  }

  function selectTile(canvas, z, x, y, limits, { maxStrokes, minScreenPx, skipEchoes, skipCover } = {}) {
    const p = getPack(canvas);
    const scale = 2 ** z;
    const tw = limits.TILE_PX / scale;
    const maxPer = Math.min(limits.TILE_MAX_STROKES, maxStrokes || limits.TILE_MAX_STROKES);
    const area = { x0: x * tw, x1: (x + 1) * tw, y0: y * tw, y1: (y + 1) * tw };
    const [b] = select(p, [area], (minScreenPx || limits.TILE_MIN_EXTENT_PX) / scale, maxPer, skipEchoes ? 0 : 64);
    const tinyBelow = LOD_MAX_SCREEN_PX / scale;
    let complete = !skipEchoes && whole(b, maxPer);
    for (let k = 0; k < b.vis.length; k++) {
      const i = b.vis[k];
      if (!skipCover) findCover(p, i);
      if (complete && p.extent[i] < tinyBelow && hasTiny(p, i)) complete = false;
    }
    const echoes = skipEchoes ? [] : findEchoes(p, b.vis, b.hidden, z, tw, area.x0, area.y0);
    return { p, sel: b.vis, complete, echoes, tinyBelow };
  }

  // One tile, ready to send (decodeBinaryTile reads it)
  function tileBytes(canvas, z, x, y, limits, opts = {}) {
    const { p, sel, complete, echoes, tinyBelow } = selectTile(canvas, z, x, y, limits, opts);
    return encodePacked(p, sel, { rev: canvas.rev, tinyBelow, cover: !opts.skipCover, complete, echoes }).bytes;
  }

  const rowStmts = new Map();
  function readRows(ids) {
    const byId = new Map();
    for (let at = 0; at < ids.length; at += 500) {
      const part = ids.slice(at, at + 500);
      let s = rowStmts.get(part.length);
      if (!s) {
        s = db.prepare(`
          SELECT id, brush, color, opacity, width, seed, ox, oy, q, pts, created_at, flag, flag_override
          FROM strokes WHERE id IN (${part.map(() => '?').join(',')})`);
        rowStmts.set(part.length, s);
      }
      for (const r of s.all(...part)) byId.set(r.id, r);
    }
    return ids.map((id) => byId.get(id));
  }

  // One tile as rows of the database, for the JSON answers. `cover` and reduced lines are added.
  function tileRows(canvas, z, x, y, limits, opts = {}) {
    const { p, sel, complete, echoes, tinyBelow } = selectTile(canvas, z, x, y, limits, opts);
    const rows = readRows(Array.from(sel, (i) => p.ids[i])).map((r, k) => {
      const i = sel[k];
      const row = { ...r };
      if (!opts.skipCover && p.coverState[i] === 2) {
        row.cover = { fineZ: Number(p.coverZ[i].toFixed(2)), fineL: Number(p.coverL[i].toFixed(3)) };
      }
      if (opts.compact && p.extent[i] < tinyBelow && hasTiny(p, i)) row.pts = tinyBytes(p, i);
      return row;
    });
    return { rows, complete, echoes };
  }

  // One face of a turning shape. `lodScale` is the size it is painted at, in px per unit.
  function faceBytes(canvas, area, minExtent, maxStrokes, lodScale) {
    const p = getPack(canvas);
    const [b] = select(p, [area], minExtent, maxStrokes, 0);
    return encodePacked(p, b.vis, {
      rev: canvas.rev, tinyBelow: LOD_MAX_SCREEN_PX / lodScale, volume: true, cover: false, complete: b.vis.length < maxStrokes,
    }).bytes;
  }

  // Ids of the up to `limit` strokes nearest to a point; null when the database can answer as fast.
  function queryNeighborhoodIds(canvas, x0, x1, y0, y1, qMin, qMax, limit = 120, cx = null, cy = null) {
    if (!canvas || canvas.stroke_count < SMALL_SHEET) return null;
    if (!isFresh(packs.get(canvas.id), canvas)) {
      ready(canvas)?.catch(() => {});
      return null;
    }
    const p = getPack(canvas);
    const { ids, minx, maxx, miny, maxy, q, removed, grid } = p;
    const centered = Number.isFinite(cx) && Number.isFinite(cy);
    const matched = [];
    const stamp = nextSeenStamp(grid);
    for (const grp of grid.tiers) {
      if (grp.maxQ < qMin || grp.minQ > qMax) continue;
      visitTierBox(grid, grp, stamp, x0, x1, y0, y1, (i) => {
        if (q[i] < qMin || q[i] > qMax || removed[i]) return true;
        if (maxx[i] < x0 || minx[i] > x1 || maxy[i] < y0 || miny[i] > y1) return true;
        const dx = (minx[i] + maxx[i]) * 0.5 - cx;
        const dy = (miny[i] + maxy[i]) * 0.5 - cy;
        matched.push({ id: ids[i], d2: centered ? dx * dx + dy * dy : -ids[i] });
        return true;
      });
    }
    if (matched.length > limit) {
      matched.sort((a, b) => a.d2 - b.d2);
      matched.length = limit;
    }
    return matched.map((m) => m.id);
  }

  // ---- finished answers ----

  function getCachedResponse(cid, rev, z, x, y) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const e = answers.get(key);
    if (!e) return null;
    answers.delete(key);
    answers.set(key, e);
    return e;
  }

  function putCachedResponse(cid, rev, z, x, y, box, jsonBuf, gzBuf, brBuf = null) {
    const key = `${cid}:${rev}:${z}:${x}:${y}`;
    const bytes = jsonBuf.length + (gzBuf ? gzBuf.length : 0) + (brBuf ? brBuf.length : 0) + 128;
    if (bytes > MAX_ANSWER_BYTES / 4) return;
    const prev = answers.get(key);
    if (prev) { answers.delete(key); answerBytes -= prev.bytes; }
    answers.set(key, { cid, ...box, jsonBuf, gzBuf, brBuf, bytes });
    answerBytes += bytes;
    for (const [k, e] of answers) {
      if (answerBytes <= MAX_ANSWER_BYTES) break;
      answers.delete(k);
      answerBytes -= e.bytes;
    }
  }

  return {
    ready,
    prewarmCanvas,
    tileBatch,
    tileBytes,
    tileRows,
    faceBytes,
    queryNeighborhoodIds,
    onAddStroke,
    onRemoveStrokes,
    onRestoreStrokes,
    onFlagsUpdated,
    getCachedResponse,
    putCachedResponse,
    getStats: () => ({
      totalBuilds, indexedSheets: packs.size, indexedStrokes: strokesHeld, buildsFor: (cid) => buildsByCanvas.get(cid) || 0,
    }),
    outer,
    clear() {
      stopped = true;
      outer.stop();
      packs.clear();
      answers.clear();
      answerBytes = 0;
      strokesHeld = 0;
    },
  };
}
