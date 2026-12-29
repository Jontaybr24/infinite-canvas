// Tile LRU cache, offscreen tile rasterizer, fallback pyramid, and incremental updates.

import { decodePoints, fromBase64, measurePoints } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
import {
  computeLocalBuriedEchoes,
  drawExcavationMask,
  partitionExcavation,
} from './depth-echoes.js';
import { fetchTile } from './net.js';

const TILE_PX = 512;
const MAX_TILES = 150;

export function makeOffscreen(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function decodeStrokePoints(s) {
  if (s._pts) return s._pts;
  const bytes = typeof s.pts === 'string' ? fromBase64(s.pts) : s.pts;
  s._pts = decodePoints(bytes, s.ox, s.oy, s.q);
  if (!s._bbox) {
    const reach = BRUSH_META_MAP[s.brush]?.reach ?? 0.8;
    s._bbox = measurePoints(s._pts, s.width, reach);
  }
  return s._pts;
}

export function drawStrokeIntoRect(ctx, stroke, originX, originY, scale) {
  const pts = decodeStrokePoints(stroke);
  const local = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    local[i] = {
      x: (pts[i].x - originX) * scale,
      y: (pts[i].y - originY) * scale,
      p: pts[i].p,
    };
  }
  drawStrokeToCtx(
    ctx,
    local,
    { color: stroke.color, opacity: stroke.opacity, width: stroke.width * scale },
    stroke.brush,
    stroke.seed,
  );
}

function boxesOverlap(a, b) {
  return a.maxx >= b.minx && a.minx <= b.maxx && a.maxy >= b.miny && a.miny <= b.maxy;
}

export function tilePixelRect(tx, ty, tileWorld, camera, vw, vh, dpr = 1) {
  const scale = camera.zoom * dpr;
  const halfW = vw * 0.5 * dpr;
  const halfH = vh * 0.5 * dpr;
  const x0 = Math.round((tx * tileWorld - camera.x) * scale + halfW);
  const y0 = Math.round((ty * tileWorld - camera.y) * scale + halfH);
  const x1 = Math.round(((tx + 1) * tileWorld - camera.x) * scale + halfW);
  const y1 = Math.round(((ty + 1) * tileWorld - camera.y) * scale + halfH);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function tileBox(tile) {
  const worldSize = TILE_PX / (2 ** tile.z);
  return {
    minx: tile.x * worldSize,
    maxx: (tile.x + 1) * worldSize,
    miny: tile.y * worldSize,
    maxy: (tile.y + 1) * worldSize,
  };
}

export function createTileStore(onTileReady) {
  const tiles = new Map(); // key -> { key, canvasId, z, x, y, canvas, strokes, maxId, serverEchoes, localEchoes }
  const inflight = new Map(); // key -> AbortController
  let macroCanvas = null;
  let canvasId = null;

  function tileKey(cid, z, x, y) {
    return `${cid}:${z}:${x}:${y}`;
  }

  function touchTile(key, tile) {
    tiles.delete(key);
    tiles.set(key, tile);
    while (tiles.size > MAX_TILES) {
      const oldest = tiles.keys().next().value;
      tiles.delete(oldest);
    }
  }

  function renderTile(tile) {
    const tctx = tile.canvas.getContext('2d');
    tctx.clearRect(0, 0, TILE_PX, TILE_PX);
    const scale = 2 ** tile.z;
    const worldSize = TILE_PX / scale;
    const ox = tile.x * worldSize;
    const oy = tile.y * worldSize;
    tile.maxId = 0;
    for (let i = 0; i < tile.strokes.length; i++) {
      decodeStrokePoints(tile.strokes[i]);
      if (tile.strokes[i].id > tile.maxId) tile.maxId = tile.strokes[i].id;
    }

    const part = partitionExcavation(tile.strokes, tile.z);
    if (!part.hasBuried) {
      for (let i = 0; i < tile.strokes.length; i++) {
        drawStrokeIntoRect(tctx, tile.strokes[i], ox, oy, scale);
      }
      return;
    }

    for (let i = 0; i < part.beforeMacro.length; i++) {
      drawStrokeIntoRect(tctx, part.beforeMacro[i], ox, oy, scale);
    }

    if (!macroCanvas) macroCanvas = makeOffscreen(TILE_PX, TILE_PX);
    const mctx = macroCanvas.getContext('2d');
    mctx.clearRect(0, 0, TILE_PX, TILE_PX);
    for (let i = 0; i < part.macroLayer.length; i++) {
      drawStrokeIntoRect(mctx, part.macroLayer[i], ox, oy, scale);
    }
    drawExcavationMask(mctx, part.fineEmerged, decodeStrokePoints, ox, oy, scale, part.carveStrength);
    tctx.drawImage(macroCanvas, 0, 0);

    for (let i = 0; i < part.fineEmerged.length; i++) {
      drawStrokeIntoRect(tctx, part.fineEmerged[i], ox, oy, scale);
    }
    for (let i = 0; i < part.afterMacro.length; i++) {
      drawStrokeIntoRect(tctx, part.afterMacro[i], ox, oy, scale);
    }
  }

  function requestTile(cid, z, x, y) {
    const key = tileKey(cid, z, x, y);
    if (tiles.has(key) || inflight.has(key)) return;
    const ctrl = new AbortController();
    inflight.set(key, ctrl);

    fetchTile(cid, z, x, y, ctrl.signal).then((res) => {
      inflight.delete(key);
      if (cid !== canvasId || !res.ok || !res.data) return;
      const tile = {
        key,
        canvasId: cid,
        z,
        x,
        y,
        canvas: makeOffscreen(TILE_PX, TILE_PX),
        strokes: res.data.strokes || [],
        serverEchoes: Array.isArray(res.data.echoes) ? res.data.echoes : [],
        localEchoes: [],
        maxId: 0,
      };
      renderTile(tile);
      touchTile(key, tile);
      if (onTileReady) onTileReady();
    }).catch(() => {
      inflight.delete(key);
    });
  }

  function drawFallbackTile(ctx, cid, z, x, y, dx, dy, dw, dh) {
    // Try parent tiles (z-1, z-2)
    for (let dz = 1; dz <= 2; dz++) {
      const pz = z - dz;
      if (pz < -12) break;
      const factor = 1 << dz;
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const parent = tiles.get(tileKey(cid, pz, px, py));
      if (parent) {
        const subX = x - px * factor;
        const subY = y - py * factor;
        const sw = TILE_PX / factor;
        ctx.drawImage(parent.canvas, subX * sw, subY * sw, sw, sw, dx, dy, dw, dh);
        return;
      }
    }
    // Try child tiles (z+1)
    if (z < 10) {
      const cz = z + 1;
      const hw = Math.floor(dw / 2);
      const hh = Math.floor(dh / 2);
      for (let cy = 0; cy < 2; cy++) {
        const cdy = cy === 0 ? dy : dy + hh;
        const cdh = cy === 0 ? hh : dh - hh;
        if (cdh <= 0) continue;
        for (let cx = 0; cx < 2; cx++) {
          const cdx = cx === 0 ? dx : dx + hw;
          const cdw = cx === 0 ? hw : dw - hw;
          if (cdw <= 0) continue;
          const child = tiles.get(tileKey(cid, cz, x * 2 + cx, y * 2 + cy));
          if (child) {
            ctx.drawImage(child.canvas, 0, 0, TILE_PX, TILE_PX, cdx, cdy, cdw, cdh);
          }
        }
      }
    }
  }

  function setCanvasId(id) {
    canvasId = id;
    for (const ctrl of inflight.values()) ctrl.abort();
    inflight.clear();
    tiles.clear();
  }

  function drawVisible(ctx, camera, vw, vh, dpr = 1) {
    if (canvasId == null) return;
    const z = camera.tileZoom();
    const tileWorld = TILE_PX / (2 ** z);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    const x0 = Math.floor(tl.x / tileWorld);
    const x1 = Math.floor(br.x / tileWorld);
    const y0 = Math.floor(tl.y / tileWorld);
    const y1 = Math.floor(br.y / tileWorld);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const rect = tilePixelRect(tx, ty, tileWorld, camera, vw, vh, dpr);
        if (rect.w <= 0 || rect.h <= 0) continue;
        const key = tileKey(canvasId, z, tx, ty);
        const tile = tiles.get(key);
        if (tile) {
          touchTile(key, tile);
          ctx.drawImage(tile.canvas, rect.x, rect.y, rect.w, rect.h);
        } else {
          drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h);
          requestTile(canvasId, z, tx, ty);
        }
      }
    }
    ctx.restore();
  }

  function applyStroke(stroke, bbox) {
    const pts = decodeStrokePoints(stroke);
    const box = bbox || stroke._bbox;
    const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);

    let changed = false;
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      const scale = 2 ** tile.z;
      if (extent * scale < 0.5) continue;
      if (!boxesOverlap(box, tileBox(tile))) continue;
      if (tile.strokes.some((s) => s.id === stroke.id)) continue;
      const worldSize = TILE_PX / scale;
      if (stroke.id > tile.maxId) {
        tile.strokes.push(stroke);
        tile.maxId = stroke.id;
        tile.localEchoes = computeLocalBuriedEchoes(tile.strokes, tile.z, worldSize);
        if (partitionExcavation(tile.strokes, tile.z).hasBuried) {
          renderTile(tile);
        } else {
          drawStrokeIntoRect(
            tile.canvas.getContext('2d'),
            stroke,
            tile.x * worldSize,
            tile.y * worldSize,
            scale,
          );
        }
      } else {
        tile.strokes.push(stroke);
        tile.strokes.sort((a, b) => a.id - b.id);
        tile.localEchoes = computeLocalBuriedEchoes(tile.strokes, tile.z, worldSize);
        renderTile(tile);
      }
      changed = true;
    }
    return changed || pts.length > 0;
  }

  function applyRemove(ids, bboxes) {
    const idSet = new Set(ids);
    let changed = false;
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      if (bboxes && bboxes.length > 0) {
        const tb = tileBox(tile);
        if (!bboxes.some((b) => boxesOverlap(b, tb))) continue;
      }
      const before = tile.strokes.length;
      tile.strokes = tile.strokes.filter((s) => !idSet.has(s.id));
      if (tile.strokes.length !== before) {
        const worldSize = TILE_PX / (2 ** tile.z);
        tile.serverEchoes = [];
        tile.localEchoes = computeLocalBuriedEchoes(tile.strokes, tile.z, worldSize);
        renderTile(tile);
        changed = true;
      }
    }
    return changed;
  }

  function applyRestore(strokes, bboxes) {
    let changed = false;
    for (let i = 0; i < strokes.length; i++) {
      const stroke = strokes[i];
      decodeStrokePoints(stroke);
      const box = (bboxes && bboxes[i]) || stroke._bbox;
      const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);
      for (const tile of tiles.values()) {
        if (tile.canvasId !== canvasId) continue;
        const scale = 2 ** tile.z;
        if (extent * scale < 0.5) continue;
        if (!boxesOverlap(box, tileBox(tile))) continue;
        if (tile.strokes.some((s) => s.id === stroke.id)) continue;
        tile.strokes.push(stroke);
        tile.strokes.sort((a, b) => a.id - b.id);
        tile.localEchoes = computeLocalBuriedEchoes(tile.strokes, tile.z, TILE_PX / scale);
        renderTile(tile);
        changed = true;
      }
    }
    return changed;
  }

  function getLoadedStrokes() {
    const map = new Map();
    for (const tile of tiles.values()) {
      if (tile.canvasId !== canvasId) continue;
      for (const s of tile.strokes) {
        if (!map.has(s.id)) {
          decodeStrokePoints(s);
          map.set(s.id, s);
        }
      }
    }
    return Array.from(map.values());
  }

  function getVisibleEchoes(camera, vw, vh) {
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
        const tile = tiles.get(tileKey(canvasId, z, tx, ty));
        if (!tile) continue;
        if (tile.serverEchoes.length > 0) out.push(...tile.serverEchoes);
        if (tile.localEchoes.length > 0) out.push(...tile.localEchoes);
      }
    }
    return out;
  }

  return {
    setCanvasId,
    drawVisible,
    applyStroke,
    applyRemove,
    applyRestore,
    getLoadedStrokes,
    getVisibleEchoes,
  };
}
