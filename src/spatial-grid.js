// Extent-tiered 2D spatial grid accelerator for O(local) tile queries on 150,000+ stroke canvases.

const MIN_TIER = -14;
const MAX_TIER = 20;
const CELL_SHIFT = 8; // cellSize = 2^(tier + 8): fits full tile query in <= 9x9 cells
const COARSE_SHIFT = 4; // 16x cellSize for multi-zoom hidden echo sampling
const MEGA_SHIFT = 8;   // 256x cellSize for ultra-wide zoomed-out echo sampling
const SAMPLE_PER_CELL = 32;
const MAX_CELLS_PER_STROKE = 16;
const MAX_PROBE_CELLS = 100;

function tierOfExtent(ext) {
  const raw = Math.floor(Math.log2(Math.max(1e-6, ext)));
  return raw < MIN_TIER ? MIN_TIER : raw > MAX_TIER ? MAX_TIER : raw;
}

function cellKey(cx, cy) {
  if (cx >= -16777216 && cx < 16777216 && cy >= -16777216 && cy < 16777216) {
    return (cx + 16777216) * 33554432 + (cy + 16777216);
  }
  return `${cx},${cy}`;
}

function pushSample(map, key, idx) {
  let list = map.get(key);
  if (!list) {
    map.set(key, [idx]);
  } else if (list.length < SAMPLE_PER_CELL) {
    list.push(idx);
  }
}

export function createGrid(capacity) {
  return { tiers: [], byTier: new Map(), seen: new Int32Array(capacity), stamp: 0 };
}

// Adds stroke `i` of a pack (see stroke-pack.js); strokes can be added at any time.
export function gridAdd(grid, p, i) {
  if (i >= grid.seen.length) {
    const seen = new Int32Array(p.cap);
    seen.set(grid.seen);
    grid.seen = seen;
  }
  const minx = p.minx[i], maxx = p.maxx[i], miny = p.miny[i], maxy = p.maxy[i], ext = p.extent[i], q = p.q[i];
  const t = tierOfExtent(ext);
  let grp = grid.byTier.get(t);
  if (!grp) {
    const cellSize = 2 ** (t + CELL_SHIFT);
    grp = {
      tier: t,
      cellSize,
      coarseSize: cellSize * (2 ** COARSE_SHIFT),
      megaSize: cellSize * (2 ** MEGA_SHIFT),
      minExt: ext, maxExt: ext, minQ: q, maxQ: q, minx, maxx, miny, maxy,
      cells: new Map(),
      coarseCells: new Map(),
      megaCells: new Map(),
      overflow: [],
      all: [],
    };
    grid.byTier.set(t, grp);
    // Largest strokes first
    grid.tiers.push(grp);
    grid.tiers.sort((a, b) => b.tier - a.tier);
  }
  if (ext < grp.minExt) grp.minExt = ext;
  if (ext > grp.maxExt) grp.maxExt = ext;
  if (q < grp.minQ) grp.minQ = q;
  if (q > grp.maxQ) grp.maxQ = q;
  if (minx < grp.minx) grp.minx = minx;
  if (maxx > grp.maxx) grp.maxx = maxx;
  if (miny < grp.miny) grp.miny = miny;
  if (maxy > grp.maxy) grp.maxy = maxy;
  grp.all.push(i);

  const inv = 1 / grp.cellSize;
  const cx0 = Math.floor(minx * inv);
  const cx1 = Math.floor(maxx * inv);
  const cy0 = Math.floor(miny * inv);
  const cy1 = Math.floor(maxy * inv);
  if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= MAX_CELLS_PER_STROKE) {
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = cellKey(cx, cy);
        const list = grp.cells.get(k);
        if (list) list.push(i);
        else grp.cells.set(k, [i]);
      }
    }
  } else {
    grp.overflow.push(i);
  }

  // Center point sample into coarse/mega grids for O(1) zoomed-out echo discovery
  const mx = (minx + maxx) * 0.5;
  const my = (miny + maxy) * 0.5;
  pushSample(grp.coarseCells, cellKey(Math.floor(mx / grp.coarseSize), Math.floor(my / grp.coarseSize)), i);
  pushSample(grp.megaCells, cellKey(Math.floor(mx / grp.megaSize), Math.floor(my / grp.megaSize)), i);
}

export function nextSeenStamp(grid) {
  grid.stamp++;
  if (grid.stamp >= 0x7fffffff) {
    grid.seen.fill(0);
    grid.stamp = 1;
  }
  return grid.stamp;
}

function probeCellMap(seen, stamp, cellMap, cellSize, qMinx, qMaxx, qMiny, qMaxy, onIndex, satOpts = null) {
  const inv = 1 / cellSize;
  const cx0 = Math.floor(qMinx * inv);
  const cx1 = Math.floor(qMaxx * inv);
  const cy0 = Math.floor(qMiny * inv);
  const cy1 = Math.floor(qMaxy * inv);
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const list = cellMap.get(cellKey(cx, cy));
      if (!list) continue;
      if (satOpts && list.length >= SAMPLE_PER_CELL) {
        satOpts.onSaturatedCell?.(cx * cellSize, (cx + 1) * cellSize, cy * cellSize, (cy + 1) * cellSize);
      }
      for (let i = 0; i < list.length; i++) {
        const idx = list[i];
        if (seen[idx] === stamp) continue;
        seen[idx] = stamp;
        if (onIndex(idx) === false) return false;
      }
    }
  }
  return true;
}

export function visitTierBox(grid, grp, stamp, qMinx, qMaxx, qMiny, qMaxy, onIndex, opts = null) {
  if (qMaxx < grp.minx || qMinx > grp.maxx || qMaxy < grp.miny || qMiny > grp.maxy) {
    return true;
  }
  const seen = grid.seen;
  const sampleOk = opts ? Boolean(opts.sampleOk) : false;
  const inv = 1 / grp.cellSize;
  const cx0 = Math.floor(qMinx * inv);
  const cx1 = Math.floor(qMaxx * inv);
  const cy0 = Math.floor(qMiny * inv);
  const cy1 = Math.floor(qMaxy * inv);
  const cellCount = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);

  if (cellCount <= MAX_PROBE_CELLS) {
    for (let i = 0; i < grp.overflow.length; i++) {
      const idx = grp.overflow[i];
      if (seen[idx] === stamp) continue;
      seen[idx] = stamp;
      if (onIndex(idx) === false) return false;
    }
    return probeCellMap(seen, stamp, grp.cells, grp.cellSize, qMinx, qMaxx, qMiny, qMaxy, onIndex);
  }

  if (sampleOk) {
    const pad = grp.maxExt;
    const pMinx = qMinx - pad, pMaxx = qMaxx + pad, pMiny = qMiny - pad, pMaxy = qMaxy + pad;
    const cInv = 1 / grp.coarseSize;
    const ccCount = (Math.floor(pMaxx * cInv) - Math.floor(pMinx * cInv) + 1)
      * (Math.floor(pMaxy * cInv) - Math.floor(pMiny * cInv) + 1);
    if (ccCount <= MAX_PROBE_CELLS) {
      return probeCellMap(seen, stamp, grp.coarseCells, grp.coarseSize, pMinx, pMaxx, pMiny, pMaxy, onIndex, opts);
    }
    const mInv = 1 / grp.megaSize;
    const mcCount = (Math.floor(pMaxx * mInv) - Math.floor(pMinx * mInv) + 1)
      * (Math.floor(pMaxy * mInv) - Math.floor(pMiny * mInv) + 1);
    if (mcCount <= MAX_PROBE_CELLS) {
      return probeCellMap(seen, stamp, grp.megaCells, grp.megaSize, pMinx, pMaxx, pMiny, pMaxy, onIndex, opts);
    }
  }

  const all = grp.all;
  for (let i = 0; i < all.length; i++) {
    const idx = all[i];
    if (seen[idx] === stamp) continue;
    seen[idx] = stamp;
    if (onIndex(idx) === false) return false;
  }
  return true;
}
