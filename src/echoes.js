// Spatial-grid O(N) buried-drawing & hidden micro-drawing echo extractor for tile queries.

import { drawZoomFromQ } from '../public/shared/codec.js';
import { flagCodeFromRow } from './safety.js';

export function extractTileEchoes(visibleRows, hiddenRows, tileZ, tileWorld, tileOriginX = null, tileOriginY = null) {
  const rows = [...visibleRows, ...hiddenRows];
  const col = (name) => rows.map((r) => r[name]);
  const flag = rows.map((r) => (typeof r.flag === 'number' ? r.flag : flagCodeFromRow(r)));
  const cols = { ids: col('id'), q: col('q'), minx: col('minx'), maxx: col('maxx'), miny: col('miny'), maxy: col('maxy'), flag };
  const vis = visibleRows.map((_, i) => i);
  const hid = hiddenRows.map((_, i) => visibleRows.length + i);
  return findEchoes(cols, vis, hid, tileZ, tileWorld, tileOriginX, tileOriginY);
}

const SPECK = 14 / 512; // of a tile: whatever is smaller is on the screen, but nobody notices it
const UNCOVERED = 2.5; // so many steps of zoom closer than a large stroke was drawn, it no longer hides what it covers

// The marks of small drawings that nobody would notice: too small to be sent (`hid`), or only a speck. A detail of a
// larger drawing is none, and neither are many small marks that make one picture together. Marks are put into cells
// the size of a speck, by place and by the zoom they were drawn at (two steps are one level).
function findSpecks({ q, minx, maxx, miny, maxy }, vis, hid, tileWorld) {
  const size = tileWorld * SPECK;
  const small = [];
  const large = [];
  for (let k = 0; k < vis.length; k++) (maxx[vis[k]] - minx[vis[k]] < size && maxy[vis[k]] - miny[vis[k]] < size ? small : large).push(vis[k]);
  const seen = small.length; // from here on the ones that were not sent
  for (let k = 0; k < hid.length; k++) small.push(hid[k]);
  if (small.length === 0) return [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const i of small) {
    if (minx[i] < x0) x0 = minx[i];
    if (miny[i] < y0) y0 = miny[i];
    if (maxx[i] > x1) x1 = maxx[i];
    if (maxy[i] > y1) y1 = maxy[i];
  }
  const wide = Math.floor((x1 - x0) / size) + 3, high = Math.floor((y1 - y0) / size) + 3; // one empty cell around
  const levelOf = (i) => Math.round(Math.log2(drawZoomFromQ(q[i])) / 2) + 32;
  const keyOf = (level, cx, cy) => (level * high + cy) * wide + cx;

  const cells = new Map();
  for (let k = 0; k < small.length; k++) {
    const i = small[k];
    const cx = Math.floor(((minx[i] + maxx[i]) / 2 - x0) / size) + 1, cy = Math.floor(((miny[i] + maxy[i]) / 2 - y0) / size) + 1;
    const level = levelOf(i);
    const key = keyOf(level, cx, cy);
    let c = cells.get(key);
    if (!c) cells.set(key, c = { level, cx, cy, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, rows: [], seen: false, done: false });
    c.rows.push(i);
    if (k < seen) c.seen = true;
    c.x0 = Math.min(c.x0, minx[i]);
    c.y0 = Math.min(c.y0, miny[i]);
    c.x1 = Math.max(c.x1, maxx[i]);
    c.y1 = Math.max(c.y1, maxy[i]);
  }
  // Where there is something larger of the same scale
  const taken = new Set();
  for (const i of large) {
    const ax = Math.max(0, Math.floor((minx[i] - x0) / size) + 1), bx = Math.min(wide - 1, Math.floor((maxx[i] - x0) / size) + 1);
    const ay = Math.max(0, Math.floor((miny[i] - y0) / size) + 1), by = Math.min(high - 1, Math.floor((maxy[i] - y0) / size) + 1);
    const level = levelOf(i);
    for (let cy = ay; cy <= by; cy++) for (let cx = ax; cx <= bx; cx++) taken.add(keyOf(level, cx, cy));
  }

  const out = [];
  for (const first of cells.values()) {
    if (first.done) continue;
    first.done = true;
    const group = [first];
    const box = { ...first };
    let isPart = false;
    for (let n = 0; n < group.length; n++) {
      const c = group[n];
      box.x0 = Math.min(box.x0, c.x0);
      box.y0 = Math.min(box.y0, c.y0);
      box.x1 = Math.max(box.x1, c.x1);
      box.y1 = Math.max(box.y1, c.y1);
      if (c.seen) box.seen = true;
      for (let level = c.level - 1; level <= c.level + 1; level++) {
        for (let cy = c.cy - 1; cy <= c.cy + 1; cy++) {
          for (let cx = c.cx - 1; cx <= c.cx + 1; cx++) {
            const key = keyOf(level, cx, cy);
            if (taken.has(key)) isPart = true;
            const next = cells.get(key);
            if (next && !next.done) { next.done = true; group.push(next); }
          }
        }
      }
    }
    if (isPart || (box.seen && Math.max(box.x1 - box.x0, box.y1 - box.y0) >= size * 2)) continue;
    for (const c of group) out.push(...c.rows);
  }
  return out;
}

// The same on columns of numbers: `vis` and `hid` are lists of row numbers.
export function findEchoes(cols, vis, hid, tileZ, tileWorld, tileOriginX, tileOriginY) {
  const { ids, q, minx, maxx, miny, maxy, flag } = cols;
  const vn = vis.length;
  const hn = hid.length;
  if (vn === 0 && hn === 0) return [];

  let minQ = Infinity;
  let maxQ = 0;
  let baseX = tileOriginX;
  let baseY = tileOriginY;
  for (const list of [vis, hid]) {
    for (let k = 0; k < list.length; k++) {
      const v = q[list[k]];
      if (v < minQ) minQ = v;
      if (v > maxQ) maxQ = v;
    }
  }

  const canHaveBuried = vn > 0 && maxQ >= minQ * 4;
  const specks = findSpecks(cols, vis, hid, tileWorld);
  if (!canHaveBuried && specks.length === 0) return [];

  const cellSize = Math.max(1e-6, tileWorld / 8);
  const buckets = new Map();
  let grid = null;
  const cellOf = (v, base) => Math.max(0, Math.min(7, Math.floor((v - base) / cellSize)));

  if (canHaveBuried) {
    if (baseX === null || baseY === null) {
      baseX = Infinity;
      baseY = Infinity;
      for (const i of vis) {
        if (minx[i] < baseX) baseX = minx[i];
        if (miny[i] < baseY) baseY = miny[i];
      }
    }
    const macros = [];
    const stillHides = (i) => Math.log2(drawZoomFromQ(q[i])) > tileZ - UNCOVERED;
    for (let k = 0; k < vn; k++) if (q[vis[k]] >= minQ * 4 && stillHides(vis[k])) macros.push(vis[k]);
    if (macros.length > 0) {
      // Single sort by q DESC (smallest macroDrawZ first), then insert up to 16 macros per cell (~50x faster than 64 sorts).
      macros.sort((a, b) => (q[b] - q[a]) || (ids[b] - ids[a]));
      grid = new Array(64);
      let fullCells = 0;
      const cellLimit = 16;
      for (let k = 0; k < macros.length && fullCells < 64; k++) {
        const m = macros[k];
        const cx1 = cellOf(maxx[m], baseX);
        const cy1 = cellOf(maxy[m], baseY);
        for (let cy = cellOf(miny[m], baseY); cy <= cy1; cy++) {
          for (let cx = cellOf(minx[m], baseX); cx <= cx1; cx++) {
            const ci = cy * 8 + cx;
            const list = grid[ci];
            if (!list) {
              grid[ci] = [m];
            } else if (list.length < cellLimit) {
              list.push(m);
              if (list.length === cellLimit) fullCells++;
            }
          }
        }
      }
    }
  }

  // Cells are numbered from the tile's corner, so one plain number can name them
  const cellX = Math.floor((baseX ?? 0) / cellSize);
  const cellY = Math.floor((baseY ?? 0) / cellSize);

  function addCandidate(i, buried, macroDrawZ) {
    const cx = (minx[i] + maxx[i]) * 0.5;
    const cy = (miny[i] + maxy[i]) * 0.5;
    const key = (Math.floor(cx / cellSize) - cellX) * 0x2000000 + (Math.floor(cy / cellSize) - cellY);
    const drawZ = Math.log2(drawZoomFromQ(q[i]));
    const desiredZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    let b = buckets.get(key);
    if (!b) {
      b = { sx: 0, sy: 0, count: 0, safeSx: 0, safeSy: 0, safeCount: 0, targetZ: desiredZ, buried, macroDrawZ };
      buckets.set(key, b);
    }
    b.sx += cx;
    b.sy += cy;
    b.count += 1;
    if (!flag[i]) {
      b.safeSx += cx;
      b.safeSy += cy;
      b.safeCount += 1;
    }
    if (desiredZ > b.targetZ) b.targetZ = desiredZ;
    if (buried) b.buried = true;
    if (macroDrawZ !== null && (b.macroDrawZ === null || macroDrawZ < b.macroDrawZ)) {
      b.macroDrawZ = macroDrawZ;
    }
  }

  function findCoveringMacroZ(i) {
    if (!grid) return null;
    const list = grid[cellOf((miny[i] + maxy[i]) * 0.5, baseY) * 8 + cellOf((minx[i] + maxx[i]) * 0.5, baseX)];
    if (!list) return null;
    for (let j = 0; j < list.length; j++) {
      const m = list[j];
      if (q[m] < q[i] * 4) break;
      if (ids[m] > ids[i] && maxx[i] >= minx[m] && minx[i] <= maxx[m] && maxy[i] >= miny[m] && miny[i] <= maxy[m]) {
        return Math.log2(drawZoomFromQ(q[m]));
      }
    }
    return null;
  }

  const isSpeck = new Set(specks);
  if (canHaveBuried) {
    for (let k = 0; k < vn; k++) {
      if (q[vis[k]] > maxQ * 0.25) continue;
      const mz = findCoveringMacroZ(vis[k]);
      if (mz !== null) { addCandidate(vis[k], true, mz); isSpeck.delete(vis[k]); }
    }
  }
  for (const i of isSpeck) {
    const mz = canHaveBuried ? findCoveringMacroZ(i) : null;
    addCandidate(i, mz !== null, mz);
  }

  if (buckets.size === 0) return [];
  return Array.from(buckets.values())
    .sort((a, b) => (Number(b.buried) - Number(a.buried)) || (b.count - a.count))
    .slice(0, 8)
    .map((b) => {
      const e = {
        x: b.sx / b.count,
        y: b.sy / b.count,
        targetZ: b.targetZ,
        count: b.count,
        buried: b.buried,
        macroDrawZ: b.macroDrawZ,
      };
      if (b.safeCount === 0) {
        e.safeCount = 0;
        e.nsfwOnly = true;
      } else if (b.safeCount < b.count) {
        e.safeCount = b.safeCount;
        e.sx = b.safeSx / b.safeCount;
        e.sy = b.safeSy / b.safeCount;
      }
      return e;
    });
}
