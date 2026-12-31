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

// The same on columns of numbers: `vis` and `hid` are lists of row numbers.
export function findEchoes({ ids, q, minx, maxx, miny, maxy, flag }, vis, hid, tileZ, tileWorld, tileOriginX, tileOriginY) {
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
  if (!canHaveBuried && hn === 0) return [];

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
    for (let k = 0; k < vn; k++) if (q[vis[k]] >= minQ * 4) macros.push(vis[k]);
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

  if (canHaveBuried) {
    for (let k = 0; k < vn; k++) {
      if (q[vis[k]] > maxQ * 0.25) continue;
      const mz = findCoveringMacroZ(vis[k]);
      if (mz !== null) addCandidate(vis[k], true, mz);
    }
  }
  for (let k = 0; k < hn; k++) {
    const mz = canHaveBuried ? findCoveringMacroZ(hid[k]) : null;
    addCandidate(hid[k], mz !== null, mz);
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
