// Tile streaming coordinator: data LRU, complete-ancestor synthesis, priority fetch & raster queues.

import { Z_MIN } from './camera.js';
import { computeLocalBuriedEchoes, partitionExcavation } from './depth-echoes.js';
import { hexLightness, releaseMacroGradientSurface } from './macro-shift.js';
import { fetchTile } from './net.js';
import { createStrokeStore, decodeStrokePoints, drawStrokeIntoRect } from './stroke-store.js';
import { createRasterPool, pickTileResolution } from './tile-pool.js';
import {
  TILE_CLIP,
  TILE_PX,
  boxesOverlap,
  drawFallbackTile,
  mergeSfwAndNsfwLayers,
  planPrefetchTargets,
  planViewTargets,
  renderTileToCanvas,
  tileBoxCoords,
  tileKey,
  tilePixelRect,
} from './tile-render.js';

export { decodeStrokePoints, drawStrokeIntoRect, tilePixelRect };

const MAX_DATA_TILES = 240;
const MAX_CONCURRENT_FETCHES = 6;
const VISIBLE_FETCH_SLOTS = 4;
const FADE_IN_MS = 160;
const TRANSITION_MS = 200;
const HOLD_MAX_MS = 260;
const EMPTY_I32 = new Int32Array(0);

function smoothstep(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

function isReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createTileStore(onTileReady, opts = {}) {
  const fetchTileFn = opts.fetchTileFn || fetchTile;
  const strokeStore = createStrokeStore();
  const rasterPool = createRasterPool({
    maxBytes: opts.maxRasterBytes,
    makeCanvas: opts.makeCanvas,
  });

  const dataTiles = new Map();
  const fetchQueue = new Map();
  const inflight = new Map();
  const rasterQueue = new Map();
  const fallbackSeen = new Set();

  let canvasId = null;
  let macroCanvas = null;
  let lastViewZ = 0;
  let prevRenderedZ = null;
  let transition = null; // { fromZ, toZ, waitStart, startTime, ready }
  let lastViewBounds = null;
  let lastProtectedKeys = new Set();
  let lastCam = null;
  let nsfwEnabled = false;
  let maxTimeMs = null; // 4th-dimension Gallery time scrubber ceiling (null = all time)

  function splitByServerFlag(strokes) {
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

  function computeLocalEchoPairs(strokes, z, worldSize) {
    if (strokes.length < 2) return { all: [], safe: [] };
    const all = computeLocalBuriedEchoes(strokes, z, worldSize);
    const { sfw, hasNsfw } = splitByServerFlag(strokes);
    const safe = hasNsfw ? (sfw.length >= 2 ? computeLocalBuriedEchoes(sfw, z, worldSize) : []) : all;
    return { all, safe };
  }

  function pickLayerCanvas(entry) {
    if (!entry) return null;
    return nsfwEnabled ? entry.canvas : (entry.nsfwCanvas || entry.canvas);
  }

  function tileHasFlaggedStroke(tile) {
    const ids = tile.strokeIds;
    for (let i = 0; i < ids.length; i++) {
      const s = strokeStore.get(ids[i]);
      if (s && (s.f || 0) > 0) return true;
    }
    return false;
  }

  function setNsfwFilterEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === nsfwEnabled) return;
    nsfwEnabled = next;
    if (!nsfwEnabled) {
      for (const tile of dataTiles.values()) {
        const r = rasterPool.get(tile.key);
        if (!r || r.nsfwCanvas) continue;
        if (tileHasFlaggedStroke(tile)) rasterPool.remove(tile.key);
      }
    }
    if (onTileReady) onTileReady();
  }

  function setMaxTime(tsMs) {
    const next = tsMs == null || !Number.isFinite(tsMs) ? null : Number(tsMs);
    if (next === maxTimeMs) return;
    maxTimeMs = next;
    rasterQueue.clear();
    rasterPool.clear();
    transition = null;
    if (onTileReady) onTileReady();
  }

  function resolveTimeFilteredStrokes(tile) {
    const strokes = resolveStrokes(tile);
    if (maxTimeMs === null) return strokes;
    const out = [];
    for (let i = 0; i < strokes.length; i++) {
      const t = strokes[i].t;
      if (t == null || t <= maxTimeMs) out.push(strokes[i]);
    }
    return out;
  }

  function rasterizeDualLayers(tile, res, existing) {
    const allStrokes = resolveTimeFilteredStrokes(tile);
    const { sfw, nsfw, hasNsfw } = splitByServerFlag(allStrokes);

    const sfwCanvas = existing && existing.res === res
      ? existing.canvas
      : rasterPool.acquireCanvas(res);
    renderTileToCanvas(sfwCanvas, res, tile, sfw, getMacroCanvas);

    let nsfwCanvas = null;
    if (hasNsfw && !nsfwEnabled) {
      nsfwCanvas = existing && existing.nsfwCanvas && existing.res === res
        ? existing.nsfwCanvas
        : rasterPool.acquireCanvas(res);
      const merged = mergeSfwAndNsfwLayers(sfw, nsfw);
      renderTileToCanvas(nsfwCanvas, res, tile, merged, getMacroCanvas);
    }
    return { sfwCanvas, nsfwCanvas, hasNsfw };
  }

  function releaseMacroCanvas() {
    if (macroCanvas) {
      macroCanvas.width = 0;
      macroCanvas.height = 0;
      macroCanvas = null;
    }
    releaseMacroGradientSurface();
  }

  function getMacroCanvas(res) {
    if (!macroCanvas || macroCanvas.width !== res) {
      releaseMacroCanvas();
      macroCanvas = opts.makeCanvas ? opts.makeCanvas(res, res) : document.createElement('canvas');
      macroCanvas.width = res;
      macroCanvas.height = res;
    }
    return macroCanvas;
  }

  function resolveStrokes(tile) {
    const ids = tile.strokeIds;
    const out = new Array(ids.length);
    let len = 0;
    for (let i = 0; i < ids.length; i++) {
      const s = strokeStore.get(ids[i]);
      if (s) out[len++] = s;
    }
    out.length = len;
    return out;
  }

  function touchDataTile(key, tile) {
    dataTiles.delete(key);
    dataTiles.set(key, tile);
    while (dataTiles.size > MAX_DATA_TILES) {
      let victimKey = null;
      for (const k of dataTiles.keys()) {
        if (!lastProtectedKeys.has(k)) { victimKey = k; break; }
      }
      if (victimKey === null) victimKey = dataTiles.keys().next().value;
      const old = dataTiles.get(victimKey);
      dataTiles.delete(victimKey);
      rasterQueue.delete(victimKey);
      rasterPool.remove(victimKey);
      if (old) strokeStore.releaseList(old.strokeIds);
    }
  }

  function trySynthesizeFromAncestor(cid, z, x, y) {
    const key = tileKey(cid, z, x, y);
    const existing = dataTiles.get(key);
    if (existing) return existing;

    for (let pz = z - 1; pz >= Z_MIN; pz--) {
      const factor = 2 ** (z - pz);
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const parent = dataTiles.get(tileKey(cid, pz, px, py));
      if (!parent || !parent.complete) continue;

      if (parent.empty) {
        const tile = {
          key, canvasId: cid, z, x, y,
          strokeIds: EMPTY_I32, complete: true, empty: true, maxId: 0,
          serverEchoes: [], localEchoes: [], rev: parent.rev,
        };
        touchDataTile(key, tile);
        return tile;
      }

      const box = tileBoxCoords(z, x, y);
      const matched = [];
      const strokes = [];
      let maxId = 0;
      for (let i = 0; i < parent.strokeIds.length; i++) {
        const id = parent.strokeIds[i];
        const s = strokeStore.get(id);
        if (s && boxesOverlap(s._bbox, box)) {
          strokeStore.retainExisting(id);
          matched.push(id);
          strokes.push(s);
          if (id > maxId) maxId = id;
        }
      }
      const worldSize = TILE_PX / (2 ** z);
      const echoPairs = computeLocalEchoPairs(strokes, z, worldSize);
      const tile = {
        key, canvasId: cid, z, x, y,
        strokeIds: matched.length > 0 ? Int32Array.from(matched) : EMPTY_I32,
        complete: true, empty: matched.length === 0, maxId,
        serverEchoes: [],
        localEchoes: echoPairs.all,
        localSafeEchoes: echoPairs.safe,
        rev: parent.rev,
      };
      touchDataTile(key, tile);
      return tile;
    }
    return null;
  }

  function enqueueRaster(key, priority, distSq, res, fromFallback) {
    const cur = rasterQueue.get(key);
    if (cur) {
      if (priority < cur.priority || (priority === cur.priority && distSq < cur.distSq)) {
        cur.priority = priority;
        cur.distSq = distSq;
      }
      cur.res = res;
      if (fromFallback) cur.fromFallback = true;
      return;
    }
    rasterQueue.set(key, { key, priority, distSq, res, fromFallback });
  }

  function enqueueFetch(cid, z, x, y, priority, distSq, res) {
    const key = tileKey(cid, z, x, y);
    if (dataTiles.has(key)) return dataTiles.get(key);
    const synth = trySynthesizeFromAncestor(cid, z, x, y);
    if (synth) {
      if (!synth.empty && !rasterPool.has(key)) {
        enqueueRaster(key, priority, distSq, res, priority === 0 && fallbackSeen.has(key));
      }
      return synth;
    }
    if (inflight.has(key)) {
      const inf = inflight.get(key);
      if (priority < inf.priority) inf.priority = priority;
      inf.res = res;
      return null;
    }
    const prev = fetchQueue.get(key);
    if (prev) {
      if (priority < prev.priority || (priority === prev.priority && distSq < prev.distSq)) {
        prev.priority = priority;
        prev.distSq = distSq;
      }
      prev.res = res;
      return null;
    }
    fetchQueue.set(key, { key, cid, z, x, y, priority, distSq, res });
    return null;
  }

  function pumpFetches() {
    while (inflight.size < MAX_CONCURRENT_FETCHES && fetchQueue.size > 0) {
      let best = null;
      for (const item of fetchQueue.values()) {
        if (inflight.size >= VISIBLE_FETCH_SLOTS && item.priority > 0) continue;
        if (!best || item.priority < best.priority
          || (item.priority === best.priority && item.distSq < best.distSq)) {
          best = item;
        }
      }
      if (!best) break;
      fetchQueue.delete(best.key);
      if (dataTiles.has(best.key) || inflight.has(best.key)) continue;

      const ctrl = new AbortController();
      inflight.set(best.key, { ctrl, z: best.z, x: best.x, y: best.y, priority: best.priority, res: best.res });

      fetchTileFn(best.cid, best.z, best.x, best.y, ctrl.signal).then((res) => {
        const meta = inflight.get(best.key);
        inflight.delete(best.key);
        if (best.cid !== canvasId || !res || !res.ok || !res.data) {
          pumpFetches();
          return;
        }
        const rawStrokes = Array.isArray(res.data.strokes) ? res.data.strokes : [];
        const ids = rawStrokes.length > 0 ? new Int32Array(rawStrokes.length) : EMPTY_I32;
        const records = new Array(rawStrokes.length);
        let maxId = 0;
        for (let i = 0; i < rawStrokes.length; i++) {
          const rec = strokeStore.retain(rawStrokes[i]);
          ids[i] = rec.id;
          records[i] = rec;
          if (rec.id > maxId) maxId = rec.id;
        }
        const prevTile = dataTiles.get(best.key);
        if (prevTile) strokeStore.releaseList(prevTile.strokeIds);

        const worldSize = TILE_PX / (2 ** best.z);
        const echoPairs = computeLocalEchoPairs(records, best.z, worldSize);
        const tile = {
          key: best.key, canvasId: best.cid, z: best.z, x: best.x, y: best.y,
          strokeIds: ids, complete: Boolean(res.data.complete), empty: ids.length === 0, maxId,
          serverEchoes: Array.isArray(res.data.echoes) ? res.data.echoes : [],
          localEchoes: echoPairs.all,
          localSafeEchoes: echoPairs.safe,
          rev: res.data.rev ?? 0,
        };
        touchDataTile(best.key, tile);
        if (tile.empty) {
          rasterPool.remove(best.key);
        } else {
          enqueueRaster(
            best.key,
            meta ? meta.priority : best.priority,
            best.distSq,
            meta ? meta.res : best.res,
            fallbackSeen.has(best.key),
          );
        }
        if (onTileReady) onTileReady();
        pumpFetches();
      }).catch(() => {
        inflight.delete(best.key);
        pumpFetches();
      });
    }
  }

  function pruneStaleQueues(z, x0, x1, y0, y1) {
    for (const [k, item] of fetchQueue) {
      if (item.priority > 0 && Math.abs(item.z - z) > 1) fetchQueue.delete(k);
    }
    for (const [k, inf] of inflight) {
      const farZoom = Math.abs(inf.z - z) > 1;
      const farPan = inf.z === z && (inf.x < x0 - 3 || inf.x > x1 + 3 || inf.y < y0 - 3 || inf.y > y1 + 3);
      if (farZoom || farPan) {
        inf.ctrl.abort();
        inflight.delete(k);
      }
    }
  }

  function drainRasterQueue(now, isMoving, minBudgetBytes) {
    if (rasterQueue.size === 0) return false;
    const budgetMs = isMoving ? 4.5 : 9.0;
    const start = typeof performance !== 'undefined' ? performance.now() : now;
    const noFade = isReducedMotion();
    let rendered = 0;

    while (rasterQueue.size > 0) {
      let best = null;
      for (const item of rasterQueue.values()) {
        if (!best || item.priority < best.priority
          || (item.priority === best.priority && item.distSq < best.distSq)) {
          best = item;
        }
      }
      if (!best) break;
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : now) - start;
      if (rendered > 0 && elapsed >= budgetMs) break;
      if (best.priority > 0 && elapsed >= budgetMs * 0.85) break;

      rasterQueue.delete(best.key);
      const tile = dataTiles.get(best.key);
      if (!tile || tile.empty) continue;

      const existing = rasterPool.get(best.key);
      const { sfwCanvas, nsfwCanvas } = rasterizeDualLayers(tile, best.res, existing);

      const shouldFade = !noFade && best.fromFallback && !existing && best.priority === 0;
      rasterPool.put(best.key, {
        key: best.key, z: tile.z, x: tile.x, y: tile.y, res: best.res,
        canvas: sfwCanvas, nsfwCanvas,
        fadeStart: shouldFade ? now : 0, rev: tile.rev,
      });
      fallbackSeen.delete(best.key);
      rendered++;
    }

    rasterPool.evictToBudget(lastProtectedKeys, minBudgetBytes, lastViewZ);
    return rasterQueue.size > 0;
  }

  function prefetchView(targetX, targetY, targetZ, vw, vh, dpr = 1) {
    if (canvasId == null || vw <= 0 || vh <= 0) return;
    const res = pickTileResolution(dpr);
    for (const t of planViewTargets(targetX, targetY, targetZ, vw, vh)) {
      enqueueFetch(canvasId, t.z, t.x, t.y, t.priority, t.distSq, res);
    }
    pumpFetches();
  }

  function setCanvasId(id) {
    canvasId = id;
    for (const inf of inflight.values()) inf.ctrl.abort();
    inflight.clear();
    fetchQueue.clear();
    rasterQueue.clear();
    fallbackSeen.clear();
    dataTiles.clear();
    strokeStore.clear();
    rasterPool.clear();
    releaseMacroCanvas();
    lastProtectedKeys.clear();
    prevRenderedZ = null;
    transition = null;
    lastCam = null;
    maxTimeMs = null;
  }

  function protectLayerBounds(layerZ, camera, vw, vh, protectedKeys) {
    const tw = TILE_PX / (2 ** layerZ);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    const lx0 = Math.floor(tl.x / tw);
    const lx1 = Math.floor(br.x / tw);
    const ly0 = Math.floor(tl.y / tw);
    const ly1 = Math.floor(br.y / tw);
    for (let ty = ly0; ty <= ly1; ty++) {
      for (let tx = lx0; tx <= lx1; tx++) {
        protectedKeys.add(tileKey(canvasId, layerZ, tx, ty));
      }
    }
  }

  function drawLayerAtZ(ctx, layerZ, camera, vw, vh, dpr, fallbackIfMissing) {
    const tw = TILE_PX / (2 ** layerZ);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    const lx0 = Math.floor(tl.x / tw);
    const lx1 = Math.floor(br.x / tw);
    const ly0 = Math.floor(tl.y / tw);
    const ly1 = Math.floor(br.y / tw);
    for (let ty = ly0; ty <= ly1; ty++) {
      for (let tx = lx0; tx <= lx1; tx++) {
        const rect = tilePixelRect(tx, ty, tw, camera, vw, vh, dpr);
        if (rect.w <= 0 || rect.h <= 0) continue;
        const key = tileKey(canvasId, layerZ, tx, ty);
        const d = dataTiles.get(key);
        if (d && d.empty) continue;
        const r = rasterPool.get(key);
        if (r) {
          rasterPool.touch(key);
          const bmp = pickLayerCanvas(r);
          if (bmp) ctx.drawImage(bmp, 0, 0, r.res, r.res, rect.x, rect.y, rect.w, rect.h);
        } else if (fallbackIfMissing) {
          drawFallbackTile(ctx, canvasId, layerZ, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
        }
      }
    }
  }

  function drawVisible(ctx, camera, vw, vh, dpr = 1, now = 0, isMoving = false) {
    if (canvasId == null) return false;
    const z = camera.tileZoom();
    const zoomChanged = prevRenderedZ !== null && z !== prevRenderedZ;
    const noFade = isReducedMotion();
    const res = pickTileResolution(dpr);
    const tileWorld = TILE_PX / (2 ** z);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    const x0 = Math.floor(tl.x / tileWorld);
    const x1 = Math.floor(br.x / tileWorld);
    const y0 = Math.floor(tl.y / tileWorld);
    const y1 = Math.floor(br.y / tileWorld);
    const cxTile = camera.x / tileWorld;
    const cyTile = camera.y / tileWorld;

    if (zoomChanged && !noFade && now > 0) {
      // Keep the last fully-rendered layer as fromZ if user zoomed through multiple levels quickly
      const fromZ = (transition && !transition.ready) ? transition.fromZ : prevRenderedZ;
      if (fromZ !== z) {
        transition = { fromZ, toZ: z, waitStart: now, startTime: 0, ready: false };
      } else {
        transition = null;
      }
    } else if (noFade) {
      transition = null;
    }

    lastViewZ = z;
    lastViewBounds = { z, x0, x1, y0, y1 };

    const protectedKeys = new Set();
    const visibleItems = [];
    let nonEmptyVisible = 0;

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const rect = tilePixelRect(tx, ty, tileWorld, camera, vw, vh, dpr);
        if (rect.w <= 0 || rect.h <= 0) continue;
        const key = tileKey(canvasId, z, tx, ty);
        const distSq = (tx + 0.5 - cxTile) ** 2 + (ty + 0.5 - cyTile) ** 2;
        protectedKeys.add(key);

        let dataTile = dataTiles.get(key);
        if (!dataTile) dataTile = trySynthesizeFromAncestor(canvasId, z, tx, ty);

        if (dataTile) {
          touchDataTile(key, dataTile);
          if (!dataTile.empty) {
            nonEmptyVisible++;
            const raster = rasterPool.get(key);
            if (!raster || raster.res !== res) {
              enqueueRaster(key, 0, distSq, res, !transition && !raster && fallbackSeen.has(key));
            }
          }
        } else {
          enqueueFetch(canvasId, z, tx, ty, 0, distSq, res);
        }

        const readyRaster = rasterPool.get(key);
        const needsFallback = Boolean(transition) || !dataTile || (!dataTile.empty && (!readyRaster || readyRaster.fadeStart > 0));
        if (needsFallback && z > Z_MIN) {
          protectedKeys.add(tileKey(canvasId, z - 1, Math.floor(tx / 2), Math.floor(ty / 2)));
        }
        visibleItems.push({ tx, ty, key, rect, dataTile });
      }
    }

    if (transition) {
      protectLayerBounds(transition.fromZ, camera, vw, vh, protectedKeys);
    }

    lastProtectedKeys = protectedKeys;
    const minBudgetBytes = Math.max(4, nonEmptyVisible + 4) * res * res * 4;
    let keepAnimating = drainRasterQueue(now, isMoving, minBudgetBytes);

    // Check if the incoming zoom layer is ready for a synchronized whole-viewport crossfade
    if (transition && !transition.ready) {
      let allReady = true;
      for (let i = 0; i < visibleItems.length; i++) {
        const it = visibleItems[i];
        const dt = it.dataTile || dataTiles.get(it.key);
        if (!dt || (!dt.empty && !rasterPool.has(it.key))) {
          allReady = false;
          break;
        }
      }
      if (allReady || (now - transition.waitStart) >= HOLD_MAX_MS) {
        transition.ready = true;
        transition.startTime = now;
        for (let i = 0; i < visibleItems.length; i++) {
          const r = rasterPool.get(visibleItems[i].key);
          if (r) r.fadeStart = 0;
          fallbackSeen.delete(visibleItems[i].key);
        }
      }
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    // Use 'medium' (bilinear, zero negative cubic ringing) when compositing adjacent tiles so
    // tile boundaries never show faint bright/dark cubic-ringing creases during zoom scaling.
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'medium';

    if (transition && now > 0) {
      if (!transition.ready) {
        // Hold seamlessly on outgoing zoom layer while incoming tiles load (zero partial chunks!)
        drawLayerAtZ(ctx, transition.fromZ, camera, vw, vh, dpr, true);
        keepAnimating = true;
      } else {
        const p = (now - transition.startTime) / TRANSITION_MS;
        if (p >= 1) {
          transition = null;
        } else if (p < 0.5) {
          // Phase 1: outgoing layer stays 1.0, incoming layer glides 0 -> 1 on top
          // (shared ink stays 100% solid, new detail & shifted colors fade in seamlessly)
          const u = smoothstep(p * 2);
          ctx.globalAlpha = 1;
          drawLayerAtZ(ctx, transition.fromZ, camera, vw, vh, dpr, true);
          ctx.globalAlpha = Math.max(0.01, u);
          for (let i = 0; i < visibleItems.length; i++) {
            const { tx, ty, key, rect, dataTile } = visibleItems[i];
            if (dataTile && dataTile.empty) continue;
            const r = rasterPool.get(key);
            if (r) {
              rasterPool.touch(key);
              const bmp = pickLayerCanvas(r);
              if (bmp) ctx.drawImage(bmp, 0, 0, r.res, r.res, rect.x, rect.y, rect.w, rect.h);
            } else {
              drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
            }
          }
          ctx.globalAlpha = 1;
          keepAnimating = true;
        } else {
          // Phase 2: outgoing layer dissolves 1 -> 0 underneath incoming layer at 1.0
          // (vanishing drawings & empty tiles fade out cleanly with zero chunks!)
          const v = smoothstep((p - 0.5) * 2);
          ctx.globalAlpha = Math.max(0.01, 1 - v);
          drawLayerAtZ(ctx, transition.fromZ, camera, vw, vh, dpr, true);
          ctx.globalAlpha = 1;
          for (let i = 0; i < visibleItems.length; i++) {
            const { tx, ty, key, rect, dataTile } = visibleItems[i];
            if (dataTile && dataTile.empty) continue;
            const r = rasterPool.get(key);
            if (r) {
              rasterPool.touch(key);
              const bmp = pickLayerCanvas(r);
              if (bmp) ctx.drawImage(bmp, 0, 0, r.res, r.res, rect.x, rect.y, rect.w, rect.h);
            } else {
              drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
            }
          }
          keepAnimating = true;
        }
      }
    }

    if (!transition) {
      for (let i = 0; i < visibleItems.length; i++) {
        const { tx, ty, key, rect, dataTile } = visibleItems[i];
        if (dataTile && dataTile.empty) { fallbackSeen.delete(key); continue; }
        const raster = rasterPool.get(key);
        if (raster) {
          rasterPool.touch(key);
          const bmp = pickLayerCanvas(raster);
          if (raster.fadeStart > 0 && now > 0) {
            const rawT = (now - raster.fadeStart) / FADE_IN_MS;
            if (rawT < 1) {
              drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
              ctx.globalAlpha = Math.max(0.01, smoothstep(rawT));
              if (bmp) ctx.drawImage(bmp, 0, 0, raster.res, raster.res, rect.x, rect.y, rect.w, rect.h);
              ctx.globalAlpha = 1;
              keepAnimating = true;
              continue;
            }
            raster.fadeStart = 0;
          }
          if (bmp) ctx.drawImage(bmp, 0, 0, raster.res, raster.res, rect.x, rect.y, rect.w, rect.h);
        } else {
          drawFallbackTile(ctx, canvasId, z, tx, ty, rect.x, rect.y, rect.w, rect.h, dataTiles, rasterPool, pickLayerCanvas);
          fallbackSeen.add(key);
        }
      }
    }
    ctx.restore();

    prevRenderedZ = z;

    pruneStaleQueues(z, x0, x1, y0, y1);
    if (fetchQueue.size <= 16 && rasterQueue.size <= 12) {
      for (const t of planPrefetchTargets(camera, z, x0, x1, y0, y1, vw, vh, lastCam, now)) {
        enqueueFetch(canvasId, t.z, t.x, t.y, t.priority, t.distSq, res);
      }
    }
    lastCam = { x: camera.x, y: camera.y, z: camera.z, t: now };
    pumpFetches();
    return keepAnimating;
  }

  function appendStrokeId(tile, id, sorted) {
    const next = new Int32Array(tile.strokeIds.length + 1);
    next.set(tile.strokeIds);
    next[tile.strokeIds.length] = id;
    if (sorted) next.sort();
    tile.strokeIds = next;
    tile.empty = false;
  }

  function isTileVisible(tile) {
    return Boolean(lastViewBounds && tile.z === lastViewBounds.z
      && tile.x >= lastViewBounds.x0 && tile.x <= lastViewBounds.x1
      && tile.y >= lastViewBounds.y0 && tile.y <= lastViewBounds.y1);
  }

  function applyStroke(stroke, bbox) {
    const pts = decodeStrokePoints(stroke);
    const box = bbox || stroke._bbox;
    const extent = Math.max(box.maxx - box.minx, box.maxy - box.miny);
    let changed = false;

    // Pre-scan all overlapping tiles to compute unified cover metadata for a live macro stroke
    // so every tile it touches shifts identically with zero tile-boundary seams.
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
        } else if (maxTimeMs === null && (rec.f || 0) === 0 && !raster.nsfwCanvas && inOrder && !partitionExcavation(strokes, tile.z, tile.x * worldSize, tile.y * worldSize).hasBuried) {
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

  function applyRemove(ids, bboxes) {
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
      tile.strokeIds = kept.length > 0 ? Int32Array.from(kept) : EMPTY_I32;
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

  function applyRestore(strokes, bboxes) {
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

  function applyFlags(updates, bboxes) {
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

  return {
    setCanvasId,
    setNsfwFilterEnabled,
    isNsfwFilterEnabled: () => nsfwEnabled,
    setMaxTime,
    getMaxTime: () => maxTimeMs,
    drawVisible,
    prefetchView,
    applyStroke,
    applyRemove,
    applyRestore,
    applyFlags,
    invalidateCompleteness() {
      for (const tile of dataTiles.values()) tile.complete = false;
    },
    trimMemory() {
      rasterQueue.clear();
      rasterPool.trim(null);
      releaseMacroCanvas();
    },
    getLoadedStrokes: () => strokeStore.materializeAll(),
    getStrokeRecords: () => strokeStore.values(),
    getStrokeCount: () => strokeStore.size(),
    getStrokeVersion: () => strokeStore.getVersion(),
    getVisibleEchoes,
    getMemoryStats: () => ({
      dataTiles: dataTiles.size,
      strokes: strokeStore.getStats(),
      raster: rasterPool.getStats(),
      inflight: inflight.size,
      fetchQueued: fetchQueue.size,
      rasterQueued: rasterQueue.size,
    }),
  };
}
