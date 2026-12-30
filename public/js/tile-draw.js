// Progressive time-sliced tile rasterizer and smooth multi-zoom viewport compositor.

import { partitionExcavation } from './depth-echoes.js';
import { applyMacroGradientShift } from './macro-shift.js';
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

const RASTER_SLICE_STROKES = 160;
const PROGRESSIVE_MIN_STROKES = 220;
const FADE_IN_MS = 160;
const TRANSITION_MS = 200;

function smoothstep(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

export function createRasterJob(tile, res, strokes, canvas, getMacroCanvas) {
  const scale = 2 ** tile.z;
  const worldSize = TILE_PX / scale;
  const ox = tile.x * worldSize;
  const oy = tile.y * worldSize;
  const tBox = { minx: ox, maxx: ox + worldSize, miny: oy, maxy: oy + worldSize };

  // Fast path for normal tiles (<= 260 strokes): render synchronously in one pass.
  if (tile.empty || strokes.length <= PROGRESSIVE_MIN_STROKES) {
    renderTileToCanvas(canvas, res, tile, strokes, getMacroCanvas);
    return { done: true, canvas };
  }

  const tctx = canvas.getContext('2d');
  const resScale = res / TILE_PX;
  tctx.setTransform(1, 0, 0, 1, 0, 0);
  tctx.clearRect(0, 0, res, res);
  const part = partitionExcavation(strokes, tile.z, ox, oy);

  return {
    done: false,
    canvas,
    tctx,
    res,
    resScale,
    tile,
    scale,
    worldSize,
    ox,
    oy,
    tBox,
    strokes,
    part,
    getMacroCanvas,
    phase: part.hasBuried ? 'before' : 'flat',
    cursor: 0,
    macroIdx: 0,
  };
}

function drawSlice(tctx, list, cursor, count, tBox, ox, oy, scale) {
  const end = Math.min(list.length, cursor + count);
  for (let i = cursor; i < end; i++) {
    const s = list[i];
    if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
    drawStrokeIntoRect(tctx, s, ox, oy, scale, TILE_CLIP);
  }
  return end;
}

export function stepRasterJob(job, deadlineMs) {
  if (job.done) return true;
  const { tctx, res, resScale, tile, scale, worldSize, ox, oy, tBox, part } = job;
  const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => 0;

  while (!job.done) {
    tctx.setTransform(resScale, 0, 0, resScale, 0, 0);

    if (job.phase === 'flat') {
      job.cursor = drawSlice(tctx, job.strokes, job.cursor, RASTER_SLICE_STROKES, tBox, ox, oy, scale);
      if (job.cursor >= job.strokes.length) {
        job.done = true;
        break;
      }
    } else if (job.phase === 'before') {
      job.cursor = drawSlice(tctx, part.beforeMacro, job.cursor, RASTER_SLICE_STROKES, tBox, ox, oy, scale);
      if (job.cursor >= part.beforeMacro.length) {
        job.phase = 'macro';
        job.macroIdx = 0;
        job.cursor = 0;
      }
    } else if (job.phase === 'macro') {
      if (job.macroIdx >= part.macroGroups.length) {
        job.phase = 'fine';
        job.cursor = 0;
      } else {
        const grp = part.macroGroups[job.macroIdx++];
        const macro = job.getMacroCanvas(res);
        const mctx = macro.getContext('2d');
        mctx.setTransform(1, 0, 0, 1, 0, 0);
        mctx.clearRect(0, 0, res, res);
        mctx.setTransform(resScale, 0, 0, resScale, 0, 0);
        let anyMacro = false;
        for (let i = 0; i < grp.strokes.length; i++) {
          const s = grp.strokes[i];
          if (s._bbox && !boxesOverlap(s._bbox, tBox)) continue;
          drawStrokeIntoRect(mctx, s, ox, oy, scale, TILE_CLIP);
          anyMacro = true;
        }
        if (anyMacro) {
          applyMacroGradientShift(
            mctx, res, grp.color, grp.fineL, ox, oy, worldSize, tile.z, grp.strength, tile.x, tile.y,
          );
          tctx.setTransform(1, 0, 0, 1, 0, 0);
          tctx.drawImage(macro, 0, 0);
        }
      }
    } else if (job.phase === 'fine') {
      if (part.fineRevealAlpha <= 0.01 || job.cursor >= part.fineEmerged.length) {
        job.phase = 'after';
        job.cursor = 0;
      } else {
        tctx.save();
        if (part.fineRevealAlpha < 0.995) tctx.globalAlpha = part.fineRevealAlpha;
        job.cursor = drawSlice(tctx, part.fineEmerged, job.cursor, RASTER_SLICE_STROKES, tBox, ox, oy, scale);
        tctx.restore();
        if (job.cursor >= part.fineEmerged.length) {
          job.phase = 'after';
          job.cursor = 0;
        }
      }
    } else {
      job.cursor = drawSlice(tctx, part.afterMacro, job.cursor, RASTER_SLICE_STROKES, tBox, ox, oy, scale);
      if (job.cursor >= part.afterMacro.length) {
        job.done = true;
        break;
      }
    }

    if (deadlineMs > 0 && nowFn() >= deadlineMs) break;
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
