// Tile LRU cache, offscreen tile rasterizer, fallback pyramid, and incremental updates.

import { decodePoints, fromBase64, measurePoints } from '../shared/codec.js';
import { BRUSH_META_MAP } from '../shared/brushes/meta.js';
import { drawStrokeToCtx } from '../shared/brushes/index.js';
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
  const tiles = new Map(); // key -> { key, canvasId, z, x, y, canvas, strokes, maxId }
  const inflight = new Map(); // key -> AbortController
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
      const s = tile.strokes[i];
      drawStrokeIntoRect(tctx, s, ox, oy, scale);
      if (s.id > tile.maxId) tile.maxId = s.id;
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
      for (let cy = 0; cy < 2; cy++) {
        for (let cx = 0; cx < 2; cx++) {
          const child = tiles.get(tileKey(cid, cz, x * 2 + cx, y * 2 + cy));
          if (child) {
            ctx.drawImage(
              child.canvas,
              0,
              0,
              TILE_PX,
              TILE_PX,
              dx + cx * dw * 0.5,
              dy + cy * dh * 0.5,
              dw * 0.5,
              dh * 0.5,
            );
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

  function drawVisible(ctx, camera, vw, vh) {
    if (canvasId == null) return;
    const z = camera.tileZoom();
    const tileWorld = TILE_PX / (2 ** z);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    const x0 = Math.floor(tl.x / tileWorld);
    const x1 = Math.floor(br.x / tileWorld);
    const y0 = Math.floor(tl.y / tileWorld);
    const y1 = Math.floor(br.y / tileWorld);
    const drawSize = tileWorld * camera.zoom;

    for (let ty = y0; ty <= y1; ty++) {
      const sy = (ty * tileWorld - camera.y) * camera.zoom + vh * 0.5;
      for (let tx = x0; tx <= x1; tx++) {
        const sx = (tx * tileWorld - camera.x) * camera.zoom + vw * 0.5;
        const key = tileKey(canvasId, z, tx, ty);
        const tile = tiles.get(key);
        if (tile) {
          touchTile(key, tile);
          ctx.drawImage(tile.canvas, sx, sy, drawSize, drawSize);
        } else {
          drawFallbackTile(ctx, canvasId, z, tx, ty, sx, sy, drawSize, drawSize);
          requestTile(canvasId, z, tx, ty);
        }
      }
    }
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
      if (stroke.id > tile.maxId) {
        tile.strokes.push(stroke);
        tile.maxId = stroke.id;
        const worldSize = TILE_PX / scale;
        drawStrokeIntoRect(
          tile.canvas.getContext('2d'),
          stroke,
          tile.x * worldSize,
          tile.y * worldSize,
          scale,
        );
      } else {
        tile.strokes.push(stroke);
        tile.strokes.sort((a, b) => a.id - b.id);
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

  return {
    setCanvasId,
    drawVisible,
    applyStroke,
    applyRemove,
    applyRestore,
    getLoadedStrokes,
  };
}
