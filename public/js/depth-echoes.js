// Scale-aware gradient shifting for buried drawings and subtle Depth Glint discovery HUD.

import { drawZoomFromQ } from '../shared/codec.js';
import { computeMacroShiftStrength, hexLightness, hexOklch, shiftedMacroRgb } from './macro-shift.js';
import { collectVisibleEchoes, createDepthHud } from './depth-glints.js';

export { collectVisibleEchoes, createDepthHud };

function boxesOverlap(a, b) {
  return a && b && a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

function strokeDrawZ(s) {
  if (s._dz !== undefined) return s._dz;
  const dz = Math.log2(drawZoomFromQ(s.q));
  s._dz = dz;
  return dz;
}

const MACRO_MIN_DEPTH = 1.15; // zoom levels past a stroke before it can move out of the way
const MACRO_MIN_PX = 16;
const FINE_MIN_GAP = 1;

// Finest drawing hidden under stroke `m`, for lists that did not come from the server.
function findLocalCover(strokes, m, mIdx) {
  let fineZ = -Infinity;
  let lightness = 0;
  let count = 0;
  for (let i = 0; i < mIdx && count < 32; i++) {
    const dz = strokeDrawZ(strokes[i]);
    if (dz < strokeDrawZ(m) + FINE_MIN_GAP || !boxesOverlap(strokes[i]._bbox, m._bbox)) continue;
    if (dz > fineZ) fineZ = dz;
    lightness += hexLightness(strokes[i].color);
    count++;
  }
  return count > 0 ? { fineZ, fineL: lightness / count } : null;
}

// True when `s`, seen at this zoom, makes room for the finer art it was painted over.
export function sinksAtZoom(s, tileZ, cover = s.cover) {
  const dz = strokeDrawZ(s);
  return Boolean(cover) && tileZ - dz >= MACRO_MIN_DEPTH && s.width * (2 ** tileZ) >= MACRO_MIN_PX
    && cover.fineZ >= dz + FINE_MIN_GAP;
}

// The same stroke in the color that lets the art on it stand out.
function recolored(s, cover, tileZ, strength) {
  if (s._shifted && s._shifted.tileZ === tileZ && s._shifted.fineZ === cover.fineZ) return s._shifted.stroke;
  const b = s._bbox;
  const [r, g, bl] = shiftedMacroRgb(
    hexOklch(s.color), cover.fineL, (b.minx + b.maxx) * 0.5, (b.miny + b.maxy) * 0.5, tileZ, strength,
  );
  const color = `#${((r << 16) | (g << 8) | bl).toString(16).padStart(6, '0')}`;
  const stroke = { ...s, color };
  if (s._relPts) s._shifted = { tileZ, fineZ: cover.fineZ, stroke };
  return stroke;
}

/**
 * Splits a tile's strokes into large strokes that lie over finer, older art (painted first, in
 * shifted colors) and everything else (painted on top, in drawing order).
 *
 * Neighboring tiles hold different strokes, so nothing here may depend on what else is in the list:
 * where a stroke goes and which color it gets follow only from the stroke itself, its `cover` from
 * the server, and the zoom. Otherwise drawings break off at the edge of a tile.
 */
export function partitionExcavation(strokes, tileZ) {
  if (!strokes || strokes.length === 0) return { hasBuried: false };
  const macros = [];
  const rest = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    const cover = s.cover === undefined && sinksAtZoom(s, tileZ, { fineZ: Infinity })
      ? findLocalCover(strokes, s, i)
      : s.cover;
    if (sinksAtZoom(s, tileZ, cover)) macros.push({ s, cover, dz: strokeDrawZ(s), tier: Math.round(strokeDrawZ(s)) });
    else rest.push(s);
  }
  if (macros.length === 0) return { hasBuried: false };

  // Strokes drawn further out lie deeper; within one scale the drawing order stays.
  macros.sort((a, b) => (a.tier - b.tier) || (a.s.id - b.s.id));
  let carveStrength = 0;
  const macroGroups = macros.map(({ s, cover, dz }) => {
    const strength = computeMacroShiftStrength(cover.fineZ - dz, tileZ - dz);
    if (strength > carveStrength) carveStrength = strength;
    return { strokes: [s], strength, paint: recolored(s, cover, tileZ, strength) };
  });
  return {
    hasBuried: true, beforeMacro: [], macroLayer: macros.map((m) => m.s), macroGroups, fineEmerged: rest, carveStrength,
  };
}

// The strokes of a tile in the order, and with the colors, they are painted at this zoom.
export function paintOrder(strokes, tileZ) {
  const part = partitionExcavation(strokes, tileZ);
  return part.hasBuried ? part.macroGroups.map((g) => g.paint).concat(part.fineEmerged) : strokes;
}

export function computeLocalBuriedEchoes(strokes, tileZ, tileWorld) {
  if (!strokes || strokes.length < 2) return [];
  const n = strokes.length;
  let minQ = Infinity;
  let maxQ = 0;
  let gx0 = Infinity;
  let gy0 = Infinity;
  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    if (s.q < minQ) minQ = s.q;
    if (s.q > maxQ) maxQ = s.q;
    if (s._bbox) {
      if (s._bbox.minx < gx0) gx0 = s._bbox.minx;
      if (s._bbox.miny < gy0) gy0 = s._bbox.miny;
    }
  }
  if (maxQ < minQ * 4) return [];

  const cellSize = Math.max(1e-6, tileWorld / 8);
  const baseX = Number.isFinite(gx0) ? gx0 : 0;
  const baseY = Number.isFinite(gy0) ? gy0 : 0;
  const macroThreshold = minQ * 4;
  const macroIdxs = [];
  for (let i = 0; i < n; i++) {
    const m = strokes[i];
    if (m.q >= macroThreshold && m._bbox) macroIdxs.push(i);
  }
  if (macroIdxs.length === 0) return [];
  macroIdxs.sort((a, b) => (strokes[b].q - strokes[a].q) || (b - a));
  const grid = new Array(64);
  let fullCells = 0;
  for (let mi = 0; mi < macroIdxs.length && fullCells < 64; mi++) {
    const i = macroIdxs[mi];
    const b = strokes[i]._bbox;
    const cx0 = Math.max(0, Math.min(7, Math.floor((b.minx - baseX) / cellSize)));
    const cx1 = Math.max(0, Math.min(7, Math.floor((b.maxx - baseX) / cellSize)));
    const cy0 = Math.max(0, Math.min(7, Math.floor((b.miny - baseY) / cellSize)));
    const cy1 = Math.max(0, Math.min(7, Math.floor((b.maxy - baseY) / cellSize)));
    for (let cy = cy0; cy <= cy1; cy++) {
      const rowOff = cy * 8;
      for (let cx = cx0; cx <= cx1; cx++) {
        const ci = rowOff + cx;
        let list = grid[ci];
        if (!list) {
          list = [i];
          grid[ci] = list;
        } else if (list.length < 16) {
          list.push(i);
          if (list.length === 16) fullCells++;
        }
      }
    }
  }

  const buckets = new Map();
  const fineCeiling = maxQ * 0.25;

  for (let i = 0; i < n; i++) {
    const s = strokes[i];
    if (s.q > fineCeiling || !s._bbox) continue;
    const b = s._bbox;
    const cx = (b.minx + b.maxx) * 0.5;
    const cy = (b.miny + b.maxy) * 0.5;
    const gcx = Math.max(0, Math.min(7, Math.floor((cx - baseX) / cellSize)));
    const gcy = Math.max(0, Math.min(7, Math.floor((cy - baseY) / cellSize)));
    const list = grid[gcy * 8 + gcx];
    if (!list) continue;

    const needQ = s.q * 4;
    let coverMacroZ = null;
    for (let j = 0; j < list.length; j++) {
      const mIdx = list[j];
      const m = strokes[mIdx];
      if (m.q < needQ) break;
      if (mIdx > i && boxesOverlap(b, m._bbox)) {
        coverMacroZ = strokeDrawZ(m);
        break;
      }
    }
    if (coverMacroZ === null) continue;

    const key = `${Math.floor(cx / cellSize)}:${Math.floor(cy / cellSize)}`;
    const drawZ = Math.log2(drawZoomFromQ(s.q));
    const targetZ = Math.max(tileZ + 2, Math.min(10, Math.round(drawZ)));
    let bk = buckets.get(key);
    if (!bk) {
      bk = { sx: 0, sy: 0, count: 0, targetZ, buried: true, macroDrawZ: coverMacroZ };
      buckets.set(key, bk);
    }
    bk.sx += cx;
    bk.sy += cy;
    bk.count += 1;
    if (targetZ > bk.targetZ) bk.targetZ = targetZ;
    if (coverMacroZ < bk.macroDrawZ) bk.macroDrawZ = coverMacroZ;
  }

  return Array.from(buckets.values()).slice(0, 8).map((bk) => ({
    x: bk.sx / bk.count,
    y: bk.sy / bk.count,
    targetZ: bk.targetZ,
    count: bk.count,
    buried: true,
    macroDrawZ: bk.macroDrawZ,
  }));
}
