// Live stroke/remove/restore/flags mutations and server-flag echo/layer helpers for TileStore.

import { computeLocalBuriedEchoes, sinksAtZoom } from './depth-echoes.js';
import { hexLightness } from './macro-shift.js';
import { decodeStrokePoints, drawStrokeIntoRect } from './stroke-store.js';
import { TILE_CLIP, TILE_PX, boxesOverlap, tileBoxCoords, tileKey } from './tile-render.js';

const EMPTY_I32 = new Int32Array(0);

// Stroke ids of a tile in little memory. Only 3D drawings seen on a face have fractions in theirs.
export function packIds(ids) {
  if (ids.length === 0) return EMPTY_I32;
  return ids.every(Number.isInteger) ? Int32Array.from(ids) : Float64Array.from(ids);
}

export function splitByServerFlag(strokes) {
  let hasNsfw = false;
  for (let i = 0; i < strokes.length; i++) {
    if ((strokes[i].f || 0) > 0) { hasNsfw = true; break; }
  }
  if (!hasNsfw) return { sfw: strokes, nsfw: [], hasNsfw: false };
  const sfw = [];
  const nsfw = [];
  for (let i = 0; i < strokes.length; i++) {
    if ((strokes[i].f || 0) > 0) nsfw.push(strokes[i]);
    else sfw.push(strokes[i]);
  }
  return { sfw, nsfw, hasNsfw: true };
}

export function computeLocalEchoPairs(strokes, z, worldSize) {
  if (strokes.length < 2) return { all: [], safe: [] };
  const all = computeLocalBuriedEchoes(strokes, z, worldSize);
  const { sfw, hasNsfw } = splitByServerFlag(strokes);
  const safe = hasNsfw ? (sfw.length >= 2 ? computeLocalBuriedEchoes(sfw, z, worldSize) : []) : all;
  return { all, safe };
}

function appendStrokeId(tile, id, sorted) {
  const Ids = Number.isInteger(id) ? tile.strokeIds.constructor : Float64Array;
  const next = new Ids(tile.strokeIds.length + 1);
  next.set(tile.strokeIds);
  next[tile.strokeIds.length] = id;
  if (sorted) next.sort();
  tile.strokeIds = next;
  tile.empty = false;
}

export function applyStrokeToTiles(ctx, stroke, bbox) {
  const { canvasId, dataTiles, strokeStore, rasterPool, resolveStrokes, isTileVisible, rasterizeDualLayers, getMaxTime } = ctx;
  const pts = decodeStrokePoints(stroke);
  const box = bbox || stroke._bbox;
  const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);
  let changed = false;

  let liveCover = stroke.cover || null;
  if (!liveCover && stroke.q > 0) {
    const maxFineQ = stroke.q * 0.5;
    let minFineQ = Infinity;
    let lSum = 0;
    let lCnt = 0;
    const seenFine = new Set();
    for (const tile of dataTiles.values()) {
      if (tile.canvasId !== canvasId || !boxesOverlap(box, tileBoxCoords(tile.z, tile.x, tile.y))) continue;
      for (let i = 0; i < tile.strokeIds.length; i++) {
        const fid = tile.strokeIds[i];
        if (fid >= stroke.id || seenFine.has(fid)) continue;
        const fs = strokeStore.get(fid);
        if (!fs || fs.q > maxFineQ || !boxesOverlap(fs._bbox, box)) continue;
        seenFine.add(fid);
        if (fs.q < minFineQ) minFineQ = fs.q;
        lSum += hexLightness(fs.color);
        lCnt++;
      }
    }
    if (lCnt > 0) {
      liveCover = {
        fineZ: Number(Math.log2(1 / (8 * minFineQ)).toFixed(2)),
        fineL: Number((lSum / lCnt).toFixed(3)),
      };
    }
  }

  for (const tile of dataTiles.values()) {
    if (tile.canvasId !== canvasId || !boxesOverlap(box, tileBoxCoords(tile.z, tile.x, tile.y))) continue;
    const scale = 2 ** tile.z;
    if (extent * scale < 0.5) { tile.complete = false; continue; }
    if (tile.strokeIds.includes(stroke.id)) continue;

    const rec = strokeStore.retain(liveCover ? { ...stroke, cover: liveCover } : stroke);
    const inOrder = rec.id > tile.maxId;
    appendStrokeId(tile, rec.id, !inOrder);
    if (inOrder) tile.maxId = rec.id;

    const strokes = resolveStrokes(tile);
    const worldSize = TILE_PX / scale;
    const echoPairs = computeLocalEchoPairs(strokes, tile.z, worldSize);
    tile.localEchoes = echoPairs.all;
    tile.localSafeEchoes = echoPairs.safe;

    const raster = rasterPool.get(tile.key);
    if (raster) {
      if (!isTileVisible(tile)) {
        rasterPool.remove(tile.key);
      } else if (
        getMaxTime() === null
        && (rec.f || 0) === 0
        && raster.canvas
        && !raster.nsfwCanvas
        && inOrder
        && !sinksAtZoom(rec, tile.z) // otherwise the newest stroke simply goes on top
      ) {
        const tctx = raster.canvas.getContext('2d');
        const resScale = raster.res / TILE_PX;
        tctx.setTransform(resScale, 0, 0, resScale, 0, 0);
        drawStrokeIntoRect(tctx, rec, tile.x * worldSize, tile.y * worldSize, scale, TILE_CLIP);
      } else {
        const { sfwCanvas, nsfwCanvas } = rasterizeDualLayers(tile, raster.res, raster);
        rasterPool.put(tile.key, { ...raster, canvas: sfwCanvas, nsfwCanvas });
      }
    }
    changed = true;
  }
  return changed || pts.length > 0;
}

// Adds strokes to the tiles they touch without painting; returns the tiles that changed.
export function addStrokesToTiles({ canvasId, dataTiles, strokeStore, resolveStrokes }, strokes) {
  const changed = [];
  for (const tile of dataTiles.values()) {
    if (tile.canvasId !== canvasId) continue;
    const box = tileBoxCoords(tile.z, tile.x, tile.y);
    const have = new Set(tile.strokeIds);
    const added = [];
    for (const s of strokes) {
      if (have.has(s.id) || !boxesOverlap(s._bbox, box)) continue;
      if (s._bbox.extent * (2 ** tile.z) < 0.5) { tile.complete = false; continue; }
      added.push(strokeStore.retain(s).id);
    }
    if (added.length === 0) continue;
    const ids = Float64Array.from([...tile.strokeIds, ...added]).sort();
    tile.strokeIds = packIds(ids);
    tile.maxId = ids[ids.length - 1];
    tile.empty = false;
    if (ids.length <= 400 && tile.serverEchoes.length === 0) {
      const echoPairs = computeLocalEchoPairs(resolveStrokes(tile), tile.z, TILE_PX / (2 ** tile.z));
      tile.localEchoes = echoPairs.all;
      tile.localSafeEchoes = echoPairs.safe;
    }
    changed.push(tile);
  }
  return changed;
}

export function applyRemoveToTiles(ctx, ids, bboxes) {
  const { canvasId, dataTiles, strokeStore, rasterPool, resolveStrokes, isTileVisible, rasterizeDualLayers } = ctx;
  const idSet = new Set(ids);
  let changed = false;
  for (const tile of dataTiles.values()) {
    if (tile.canvasId !== canvasId) continue;
    if (bboxes && bboxes.length > 0) {
      const tb = tileBoxCoords(tile.z, tile.x, tile.y);
      if (!bboxes.some((b) => boxesOverlap(b, tb))) continue;
    }
    const kept = [];
    let removedAny = false;
    for (let i = 0; i < tile.strokeIds.length; i++) {
      const id = tile.strokeIds[i];
      if (idSet.has(id)) { strokeStore.release(id); removedAny = true; }
      else kept.push(id);
    }
    if (!removedAny) continue;
    tile.strokeIds = packIds(kept);
    tile.empty = kept.length === 0;
    tile.serverEchoes = [];
    const strokes = resolveStrokes(tile);
    const echoPairs = computeLocalEchoPairs(strokes, tile.z, TILE_PX / (2 ** tile.z));
    tile.localEchoes = echoPairs.all;
    tile.localSafeEchoes = echoPairs.safe;
    const raster = rasterPool.get(tile.key);
    if (raster) {
      if (tile.empty || !isTileVisible(tile)) rasterPool.remove(tile.key);
      else {
        const { sfwCanvas, nsfwCanvas } = rasterizeDualLayers(tile, raster.res, raster);
        rasterPool.put(tile.key, { ...raster, canvas: sfwCanvas, nsfwCanvas });
      }
    }
    changed = true;
  }
  return changed;
}

export function applyRestoreToTiles(ctx, strokes, bboxes) {
  const { canvasId, dataTiles, strokeStore, rasterPool, resolveStrokes, isTileVisible, rasterizeDualLayers } = ctx;
  let changed = false;
  for (let i = 0; i < strokes.length; i++) {
    const stroke = strokes[i];
    decodeStrokePoints(stroke);
    const box = (bboxes && bboxes[i]) || stroke._bbox;
    const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);
    for (const tile of dataTiles.values()) {
      if (tile.canvasId !== canvasId || !boxesOverlap(box, tileBoxCoords(tile.z, tile.x, tile.y))) continue;
      const scale = 2 ** tile.z;
      if (extent * scale < 0.5) { tile.complete = false; continue; }
      if (tile.strokeIds.includes(stroke.id)) continue;
      const rec = strokeStore.retain(stroke);
      appendStrokeId(tile, rec.id, true);
      if (rec.id > tile.maxId) tile.maxId = rec.id;
      const tileStrokes = resolveStrokes(tile);
      const echoPairs = computeLocalEchoPairs(tileStrokes, tile.z, TILE_PX / scale);
      tile.localEchoes = echoPairs.all;
      tile.localSafeEchoes = echoPairs.safe;
      const raster = rasterPool.get(tile.key);
      if (raster) {
        if (!isTileVisible(tile)) rasterPool.remove(tile.key);
        else {
          const { sfwCanvas, nsfwCanvas } = rasterizeDualLayers(tile, raster.res, raster);
          rasterPool.put(tile.key, { ...raster, canvas: sfwCanvas, nsfwCanvas });
        }
      }
      changed = true;
    }
  }
  return changed;
}

export function applyFlagsToTiles(ctx, updates, bboxes) {
  const { canvasId, dataTiles, strokeStore, rasterPool, resolveStrokes, isTileVisible, rasterizeDualLayers } = ctx;
  const changedIds = strokeStore.updateFlags(updates);
  if (changedIds.length === 0 && (!bboxes || bboxes.length === 0)) return false;
  const idSet = new Set(changedIds);
  let changed = false;

  for (const tile of dataTiles.values()) {
    if (tile.canvasId !== canvasId) continue;
    let hit = false;
    if (idSet.size > 0) {
      const ids = tile.strokeIds;
      for (let i = 0; i < ids.length; i++) {
        if (idSet.has(ids[i])) { hit = true; break; }
      }
    }
    if (!hit && bboxes && bboxes.length > 0 && tile.serverEchoes.length > 0) {
      const tb = tileBoxCoords(tile.z, tile.x, tile.y);
      if (bboxes.some((b) => boxesOverlap(b, tb))) {
        tile.serverEchoes = [];
        tile.complete = false;
        changed = true;
      }
    }
    if (!hit) continue;

    const strokes = resolveStrokes(tile);
    const echoPairs = computeLocalEchoPairs(strokes, tile.z, TILE_PX / (2 ** tile.z));
    tile.localEchoes = echoPairs.all;
    tile.localSafeEchoes = echoPairs.safe;
    tile.serverEchoes = [];

    const raster = rasterPool.get(tile.key);
    if (raster) {
      if (!isTileVisible(tile)) {
        rasterPool.remove(tile.key);
      } else {
        const { sfwCanvas, nsfwCanvas } = rasterizeDualLayers(tile, raster.res, raster);
        rasterPool.put(tile.key, { ...raster, canvas: sfwCanvas, nsfwCanvas });
      }
    }
    changed = true;
  }
  return changed;
}

export function collectTileEchoes(canvasId, dataTiles, camera, vw, vh, nsfwEnabled) {
  if (canvasId == null) return [];
  const z = camera.tileZoom();
  const tileWorld = TILE_PX / (2 ** z);
  const tl = camera.screenToWorld(0, 0, vw, vh);
  const br = camera.screenToWorld(vw, vh, vw, vh);
  const x0 = Math.floor(tl.x / tileWorld);
  const x1 = Math.floor(br.x / tileWorld);
  const y0 = Math.floor(tl.y / tileWorld);
  const y1 = Math.floor(br.y / tileWorld);
  const out = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const tile = dataTiles.get(tileKey(canvasId, z, tx, ty));
      if (!tile) continue;
      if (tile.serverEchoes.length > 0) {
        if (nsfwEnabled) {
          for (let i = 0; i < tile.serverEchoes.length; i++) {
            const e = tile.serverEchoes[i];
            if (e.nsfwOnly) continue;
            if (e.safeCount != null && e.safeCount < e.count) {
              out.push({ ...e, x: e.sx ?? e.x, y: e.sy ?? e.y, count: e.safeCount });
            } else {
              out.push(e);
            }
          }
        } else {
          out.push(...tile.serverEchoes);
        }
      }
      const loc = nsfwEnabled ? (tile.localSafeEchoes || tile.localEchoes) : tile.localEchoes;
      if (loc && loc.length > 0) out.push(...loc);
    }
  }
  return out;
}
