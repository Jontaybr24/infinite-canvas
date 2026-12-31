// Progressive time-sliced tile rasterizer and smooth multi-zoom viewport compositor.

import { paintOrder } from './depth-echoes.js';
import { drawStrokeIntoRect } from './stroke-store.js';
import {
  TILE_CLIP,
  TILE_PX,
  boxesOverlap,
  drawFallbackTile,
  renderTileToCanvas,
  tileKey,
  tilePixelRect,
} from './tile-render.js';

const RASTER_SLICE_STROKES = 10; // strokes between two looks at the clock
const PROGRESSIVE_MIN_STROKES = 40;
const FLUSH_MS = 1;
const FADE_IN_MS = 160;
const TRANSITION_MS = 200;

function smoothstep(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export function createRasterJob(tile, res, strokes, canvas) {
  // Tiles with few strokes are painted in one go.
  if (tile.empty || strokes.length <= PROGRESSIVE_MIN_STROKES) {
    renderTileToCanvas(canvas, res, tile, strokes);
    return { done: true, canvas };
  }

  const scale = 2 ** tile.z;
  const worldSize = TILE_PX / scale;
  const ox = tile.x * worldSize;
  const oy = tile.y * worldSize;
  const tctx = canvas.getContext('2d');
  tctx.setTransform(1, 0, 0, 1, 0, 0);
  tctx.clearRect(0, 0, res, res);
  return {
    done: false,
    canvas,
    tctx,
    resScale: res / TILE_PX,
    scale,
    ox,
    oy,
    tBox: { minx: ox, maxx: ox + worldSize, miny: oy, maxy: oy + worldSize },
    strokes: paintOrder(strokes, tile.z),
    cursor: 0,
  };
}

let probe = null;
// Browsers only note down strokes and paint them later, all in one go. Looking at one pixel makes them
// paint now, so the clock counts the real work.
function flush(canvas) {
  if (typeof document === 'undefined') return; // tests run without a page
  if (!probe) {
    const c = document.createElement('canvas');
    c.width = 1; c.height = 1;
    probe = c.getContext('2d');
  }
  probe.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
}

export function stepRasterJob(job, deadlineMs) {
  if (job.done) return true;
  const { tctx, resScale, scale, ox, oy, tBox, strokes } = job;
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => 0;
  tctx.setTransform(resScale, 0, 0, resScale, 0, 0);
  let flushedAt = nowFn();
  while (!job.done) {
    const end = Math.min(strokes.length, job.cursor + RASTER_SLICE_STROKES);
    for (; job.cursor < end; job.cursor++) {
      const s = strokes[job.cursor];
      if (!s._bbox || boxesOverlap(s._bbox, tBox)) drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
    }
    if (deadlineMs > 0 && nowFn() - flushedAt >= FLUSH_MS) { flush(job.canvas); flushedAt = nowFn(); }
    if (job.cursor >= strokes.length) job.done = true;
    else if (deadlineMs > 0 && nowFn() >= deadlineMs) break;
  }
  return job.done;
}

export function drawLayerAtZ(ctx, canvasId, layerZ, camera, vw, vh, dpr, dataTiles, rasterPool, pickLayerCanvas, fallbackIfMissing) {
  const tw = TILE_PX / (2 ** layerZ);
  const tl = camera.screenToWorld(0, 0, vw, vh);
  const br = camera.screenToWorld(vw, vh, vw, vh);
  for (let ty = Math.floor(tl.y / tw); ty <= Math.floor(br.y / tw); ty++) {
    for (let tx = Math.floor(tl.x / tw); tx <= Math.floor(br.x / tw); tx++) {
      const rect = tilePixelRect(tx, ty, tw, camera, vw, vh, dpr);
      if (rect.w <= 0 || rect.h <= 0) continue;
      const key = tileKey(canvasId, layerZ, tx, ty);
      const d = dataTiles.get(key);
      if (d && d.empty) continue;
      const r = rasterPool.get(key);
      const bmp = r ? pickLayerCanvas(r) : null;
      if (r && bmp) {
        rasterPool.touch(key);
        ctx.drawImage(bmp, 0, 0, r.res, r.res, rect.x, rect.y, rect.w, rect.h);
      } else if (fallbackIfMissing) {
        drawFallbackTile(ctx, canvasId, layerZ, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
      }
    }
  }
}

export function compositeVisibleTiles(params) {
  const {
    ctx, canvasId, z, camera, vw, vh, dpr, now,
    visibleItems, transition, dataTiles, rasterPool, fallbackSeen, pickLayerCanvas,
  } = params;
  let nextTransition = transition;
  let keepAnimating = false;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'medium';

  const drawVisibleList = () => {
    for (let i = 0; i < visibleItems.length; i++) {
      const { tx, ty, key, rect, dataTile } = visibleItems[i];
      if (dataTile && dataTile.empty) continue;
      const r = rasterPool.get(key);
      const bmp = r ? pickLayerCanvas(r) : null;
      if (r && bmp) {
        rasterPool.touch(key);
        ctx.drawImage(bmp, 0, 0, r.res, r.res, rect.x, rect.y, rect.w, rect.h);
      } else {
        drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
      }
    }
  };

  if (nextTransition && now > 0) {
    if (!nextTransition.ready) {
      drawLayerAtZ(ctx, canvasId, nextTransition.fromZ, camera, vw, vh, dpr, dataTiles, rasterPool, pickLayerCanvas, true);
      keepAnimating = true;
    } else {
      const p = (now - nextTransition.startTime) / TRANSITION_MS;
      if (p >= 1) {
        nextTransition = null;
      } else if (p < 0.5) {
        const u = smoothstep(p * 2);
        ctx.globalAlpha = 1;
        drawLayerAtZ(ctx, canvasId, nextTransition.fromZ, camera, vw, vh, dpr, dataTiles, rasterPool, pickLayerCanvas, true);
        ctx.globalAlpha = Math.max(0.01, u);
        drawVisibleList();
        ctx.globalAlpha = 1;
        keepAnimating = true;
      } else {
        const v = smoothstep((p - 0.5) * 2);
        ctx.globalAlpha = Math.max(0.01, 1 - v);
        drawLayerAtZ(ctx, canvasId, nextTransition.fromZ, camera, vw, vh, dpr, dataTiles, rasterPool, pickLayerCanvas, true);
        ctx.globalAlpha = 1;
        drawVisibleList();
        keepAnimating = true;
      }
    }
  }

  if (!nextTransition) {
    for (let i = 0; i < visibleItems.length; i++) {
      const { tx, ty, key, rect, dataTile } = visibleItems[i];
      if (dataTile && dataTile.empty) { fallbackSeen.delete(key); continue; }
      const raster = rasterPool.get(key);
      const bmp = raster ? pickLayerCanvas(raster) : null;
      if (raster && bmp) {
        rasterPool.touch(key);
        if (raster.fadeStart > 0 && now > 0) {
          const rawT = (now - raster.fadeStart) / FADE_IN_MS;
          if (rawT < 1) {
            const drewFb = drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
            if (drewFb) {
              ctx.globalAlpha = Math.max(0.01, smoothstep(rawT));
              ctx.drawImage(bmp, 0, 0, raster.res, raster.res, rect.x, rect.y, rect.w, rect.h);
              ctx.globalAlpha = 1;
              keepAnimating = true;
              continue;
            }
          }
          raster.fadeStart = 0;
        }
        ctx.drawImage(bmp, 0, 0, raster.res, raster.res, rect.x, rect.y, rect.w, rect.h);
      } else {
        drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
        fallbackSeen.add(key);
      }
    }
  }

  ctx.restore();
  return { transition: nextTransition, keepAnimating };
}
