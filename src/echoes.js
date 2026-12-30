// Spatial-grid O(N) buried-drawing & hidden micro-drawing echo extractor for tile queries.

import { drawZoomFromQ } from '../public/shared/codec.js';
import { flagCodeFromRow } from './safety.js';

function rowsOverlap(a, b) {
  return a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

export function extractTileEchoes(visibleRows, hiddenRows, tileZ, tileWorld, tileOriginX = null, tileOriginY = null) {
  const vn = visibleRows.length;
  const hn = hiddenRows.length;
  if (vn === 0 && hn === 0) return [];

  let minQ = Infinity;
  let maxQ = 0;
  let baseX = tileOriginX;
  let baseY = tileOriginY;
  for (let i = 0; i < vn; i++) {
    const q = visibleRows[i].q;
    if (q < minQ) minQ = q;
    if (q > maxQ) maxQ = q;
  }
  for (let i = 0; i < hn; i++) {
    const q = hiddenRows[i].q;
    if (q < minQ) minQ = q;
    if (q > maxQ) maxQ = q;
  }

  const canHaveBuried = vn > 0 && maxQ >= minQ * 4;
  if (!canHaveBuried && hn === 0) return [];

  const cellSize = Math.max(1e-6, tileWorld / 8);
  const buckets = new Map();
  let grid = null;

  if (canHaveBuried) {
    if (baseX === null || baseY === null) {
      let gx0 = Infinity;
      let gy0 = Infinity;
      for (let i = 0; i < vn; i++) {
        if (visibleRows[i].minx < gx0) gx0 = visibleRows[i].minx;
        if (visibleRows[i].miny < gy0) gy0 = visibleRows[i].miny;
      }
      baseX = Number.isFinite(gx0) ? gx0 : 0;
      baseY = Number.isFinite(gy0) ? gy0 : 0;
    }

    const macroThreshold = minQ * 4;
    const macros = [];
    for (let i = 0; i < vn; i++) {
      const m = visibleRows[i];
      if (m.q >= macroThreshold) macros.push(m);
    }
    if (macros.length > 0) {
      // Single sort by q DESC (smallest macroDrawZ first), then insert up to 16 macros per cell (~50x faster than 64 sorts).
      macros.sort((a, b) => (b.q - a.q) || (b.id - a.id));
      grid = new Array(64);
      let fullCells = 0;
      const cellLimit = 16;
      for (let i = 0; i < macros.length && fullCells < 64; i++) {
        const m = macros[i];
        const cx0 = Math.max(0, Math.min(7, Math.floor((m.minx - baseX) / cellSize)));
        const cx1 = Math.max(0, Math.min(7, Math.floor((m.maxx - baseX) / cellSize)));
        const cy0 = Math.max(0, Math.min(7, Math.floor((m.miny - baseY) / cellSize)));
        const cy1 = Math.max(0, Math.min(7, Math.floor((m.maxy - baseY) / cellSize)));
        for (let cy = cy0; cy <= cy1; cy++) {
          const rowOff = cy * 8;
          for (let cx = cx0; cx <= cx1; cx++) {
            const ci = rowOff + cx;
            let list = grid[ci];
            if (!list) {
              list = [m];
              grid[ci] = list;
            } else if (list.length < cellLimit) {
              list.push(m);
              if (list.length === cellLimit) fullCells++;
            }
          }
        }
      }
    }
  }

  function addCandidate(r, buried, macroDrawZ) {
    const cx = (r.minx + r.maxx) * 0.5;
    const cy = (r.miny + r.maxy) * 0.5;
    const key = `${Math.floor(cx / cellSize)}:${Math.floor(cy / cellSize)}`;
    const drawZ = Math.log2(drawZoomFromQ(r.q));
    const desiredZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    const isFlagged = typeof r.flag === 'number' ? r.flag > 0 : flagCodeFromRow(r) > 0;
    let b = buckets.get(key);
    if (!b) {
      b = { sx: 0, sy: 0, count: 0, safeSx: 0, safeSy: 0, safeCount: 0, targetZ: desiredZ, buried, macroDrawZ };
      buckets.set(key, b);
    }
    b.sx += cx;
    b.sy += cy;
    b.count += 1;
    if (!isFlagged) {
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

  function findCoveringMacroZ(s) {
    if (!grid) return null;
    const cx = Math.max(0, Math.min(7, Math.floor(((s.minx + s.maxx) * 0.5 - baseX) / cellSize)));
    const cy = Math.max(0, Math.min(7, Math.floor(((s.miny + s.maxy) * 0.5 - baseY) / cellSize)));
    const list = grid[cy * 8 + cx];
    if (!list) return null;
    const needQ = s.q * 4;
    for (let j = 0; j < list.length; j++) {
      const m = list[j];
      if (m.q < needQ) break;
      if (m.id > s.id && rowsOverlap(s, m)) {
        return Math.log2(drawZoomFromQ(m.q));
      }
    }
    return null;
  }

  if (canHaveBuried) {
    const fineCeiling = maxQ * 0.25;
    for (let i = 0; i < vn; i++) {
      const s = visibleRows[i];
      if (s.q > fineCeiling) continue;
      const mz = findCoveringMacroZ(s);
      if (mz !== null) addCandidate(s, true, mz);
    }
  }

  for (let i = 0; i < hn; i++) {
    const s = hiddenRows[i];
    const mz = canHaveBuried ? findCoveringMacroZ(s) : null;
    addCandidate(s, mz !== null, mz);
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
