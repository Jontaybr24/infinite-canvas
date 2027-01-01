// Tile streaming coordinator: data LRU, chunked decode, complete-ancestor synthesis, and budgeted rasterization.

import { Z_MIN } from './camera.js';
import { createLiveJournal } from './live-journal.js';
import { fetchTile, fetchTileBatch } from './net.js';
import { createStrokeStore, decodeStrokePoints, drawStrokeIntoRect } from './stroke-store.js';
import { createRasterPool, pickTileResolution } from './tile-pool.js';
import { compositeVisibleTiles, createRasterJob, stepRasterJob } from './tile-draw.js';
import {
  addStrokesToTiles,
  applyFlagsToTiles,
  applyRemoveToTiles,
  applyRestoreToTiles,
  applyStrokeToTiles,
  collectTileEchoes,
  computeLocalEchoPairs,
  packIds,
  splitByServerFlag,
} from './tile-mutations.js';
import {
  TILE_PX,
  boxesOverlap,
  mergeSfwAndNsfwLayers,
  planPrefetchTargets,
  planViewTargets,
  renderTileToCanvas,
  tileBoxCoords,
  tileKey,
  tilePixelRect,
} from './tile-render.js';

export { decodeStrokePoints, drawStrokeIntoRect, tilePixelRect };

const MAX_DATA_TILES = 360;
const MAX_CONCURRENT_FETCHES = 12;
const VISIBLE_FETCH_SLOTS = 8;
const INGEST_CHUNK_THRESHOLD = 240;
const INGEST_STROKES_PER_SLICE = 480;
const HOLD_MAX_MS = 220;
const MAX_LAYER_GAP = 3; // zoom levels between the old and the new picture of a crossfade
const RETRY_FIRST_MS = 350;
const RETRY_MAX_MS = 8000;
const EMPTY_I32 = new Int32Array(0);

function isReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function createTileStore(onTileReady, opts = {}) {
  const fetchTileFn = opts.fetchTileFn || fetchTile;
  const fetchTileBatchFn = opts.fetchTileBatchFn || (opts.fetchTileFn ? null : fetchTileBatch);
  const strokeStore = createStrokeStore();
  const rasterPool = createRasterPool({
    maxBytes: opts.maxRasterBytes,
    makeCanvas: opts.makeCanvas,
  });

  const journal = createLiveJournal();
  const dataTiles = new Map();
  const fetchQueue = new Map();
  const inflight = new Map();
  const ingestQueue = new Map(); // key -> chunked decode job for large tiles (>240 strokes)
  const rasterQueue = new Map();
  const fallbackSeen = new Set();

  let canvasId = null;
  let lastViewZ = 0;
  let prevRenderedZ = null;
  let settled = false;
  let transition = null;
  let lastViewBounds = null;
  let lastProtectedKeys = new Set();
  let lastCam = null;
  let nsfwEnabled = false;
  let maxTimeMs = null;
  let extraFor = null; // canvas id -> strokes to add to its tiles, see face-cast.js

  let activeRasterJob = null;

  let failStreak = 0;
  let retryTimer = null;

  // A stale tile stays on screen but counts as missing for fetching.
  const hasFresh = (key) => {
    const t = dataTiles.get(key);
    return Boolean(t && !t.stale);
  };

  // Failed requests wait a little longer each time, then the view asks again by itself.
  function noteFetchFailure(ctrl) {
    if (ctrl.signal.aborted || retryTimer) return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * (2 ** failStreak++));
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (onTileReady) onTileReady();
      pumpFetches();
    }, delay);
    if (retryTimer.unref) retryTimer.unref();
  }

  function dropActiveRasterJob() {
    if (!activeRasterJob) return;
    if (activeRasterJob.staging && activeRasterJob.canvas) {
      rasterPool.recycleCanvas(activeRasterJob.canvas, activeRasterJob.res);
    }
    activeRasterJob = null;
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
    dropActiveRasterJob();
    for (const tile of dataTiles.values()) {
      const r = rasterPool.get(tile.key);
      if (!r) continue;
      if (nsfwEnabled ? !r.canvas : (!r.nsfwCanvas && tileHasFlaggedStroke(tile))) {
        rasterPool.remove(tile.key);
      }
    }
    if (onTileReady) onTileReady();
  }

  function setMaxTime(tsMs) {
    const next = tsMs == null || !Number.isFinite(tsMs) ? null : Number(tsMs);
    if (next === maxTimeMs) return;
    maxTimeMs = next;
    dropActiveRasterJob();
    rasterQueue.clear();
    rasterPool.clear();
    transition = null;
    if (onTileReady) onTileReady();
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

    if (hasNsfw && !nsfwEnabled) {
      const nsfwCanvas = existing && existing.nsfwCanvas && existing.res === res
        ? existing.nsfwCanvas
        : rasterPool.acquireCanvas(res);
      renderTileToCanvas(nsfwCanvas, res, tile, mergeSfwAndNsfwLayers(sfw, nsfw));
      return { sfwCanvas: null, nsfwCanvas, hasNsfw };
    }

    const sfwCanvas = existing && existing.canvas && existing.res === res
      ? existing.canvas
      : rasterPool.acquireCanvas(res);
    renderTileToCanvas(sfwCanvas, res, tile, sfw);
    return { sfwCanvas, nsfwCanvas: null, hasNsfw };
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
    if (existing && !existing.stale) return existing;

    for (let pz = z - 1; pz >= Z_MIN; pz--) {
      const factor = 2 ** (z - pz);
      const px = Math.floor(x / factor);
      const py = Math.floor(y / factor);
      const parent = dataTiles.get(tileKey(cid, pz, px, py));
      if (!parent || !parent.complete || parent.stale) continue;

      if (parent.empty) {
        const tile = {
          key, canvasId: cid, z, x, y,
          strokeIds: EMPTY_I32, complete: true, empty: true, maxId: 0,
          serverEchoes: [], localEchoes: [], localSafeEchoes: [], rev: parent.rev,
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
        strokeIds: packIds(matched),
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

  // Live events that arrived while this tile was on its way are newer than its contents.
  function applyJournal(job) {
    const kept = [];
    const records = [];
    for (let i = 0; i < job.cursor; i++) {
      const id = job.ids[i];
      if (journal.isRemoved(id)) { strokeStore.release(id); continue; }
      const f = journal.flagOf(id);
      if (f !== undefined) job.records[i].f = f;
      kept.push(id);
      records.push(job.records[i]);
    }
    const have = new Set(kept);
    const box = tileBoxCoords(job.z, job.x, job.y);
    const scale = 2 ** job.z;
    let added = false;
    for (const e of journal.addedOn(job.cid)) {
      if (have.has(e.stroke.id)) continue;
      const b = e.bbox || (decodeStrokePoints(e.stroke), e.stroke._bbox);
      if (!b || !boxesOverlap(b, box)) continue;
      if (Math.max(b.maxx - b.minx, b.maxy - b.miny) * scale < 0.5) { job.complete = false; continue; }
      const rec = strokeStore.retain(e.stroke);
      const f = journal.flagOf(rec.id);
      if (f !== undefined) rec.f = f;
      kept.push(rec.id);
      records.push(rec);
      if (rec.id > job.maxId) job.maxId = rec.id;
      added = true;
    }
    if (!added && kept.length === job.cursor) return;
    if (added) records.sort((a, b) => a.id - b.id);
    job.records = records;
    job.ids = packIds(records.map((rec) => rec.id));
    job.cursor = job.ids.length;
  }

  function finalizeIngestedTile(job) {
    if (job.cid !== canvasId) {
      strokeStore.releaseList(job.ids.subarray(0, job.cursor));
      return;
    }
    failStreak = 0;
    applyJournal(job);
    const prevTile = dataTiles.get(job.key);
    if (prevTile) strokeStore.releaseList(prevTile.strokeIds);

    // Server tiles already supply authoritative `serverEchoes`; avoid redundant O(N) local recompute.
    const hasServerEchoes = job.serverEchoes && job.serverEchoes.length > 0;
    const worldSize = TILE_PX / (2 ** job.z);
    const echoPairs = (!hasServerEchoes && job.records.length <= 400)
      ? computeLocalEchoPairs(job.records, job.z, worldSize)
      : { all: [], safe: [] };
    const tile = {
      key: job.key, canvasId: job.cid, z: job.z, x: job.x, y: job.y,
      strokeIds: job.ids, complete: job.complete, empty: job.ids.length === 0, maxId: job.maxId,
      serverEchoes: job.serverEchoes,
      localEchoes: echoPairs.all,
      localSafeEchoes: echoPairs.safe,
      rev: job.rev,
    };
    touchDataTile(job.key, tile);
    if (tile.empty) {
      rasterPool.remove(job.key);
    } else {
      enqueueRaster(job.key, job.priority, job.distSq, job.res, fallbackSeen.has(job.key));
    }
  }

  function drainIngestQueue(now, isMoving) {
    if (ingestQueue.size === 0) return false;
    const budgetMs = isMoving ? 2.5 : 4;
    const start = typeof performance !== 'undefined' ? performance.now() : now;

    while (ingestQueue.size > 0) {
      let best = null;
      for (const job of ingestQueue.values()) {
        if (!best || job.priority < best.priority
          || (job.priority === best.priority && job.distSq < best.distSq)) {
          best = job;
        }
      }
      if (!best) break;
      if (best.cid !== canvasId) {
        ingestQueue.delete(best.key);
        strokeStore.releaseList(best.ids.subarray(0, best.cursor));
        continue;
      }

      const end = Math.min(best.rawStrokes.length, best.cursor + INGEST_STROKES_PER_SLICE);
      for (let i = best.cursor; i < end; i++) {
        const rec = strokeStore.retain(best.rawStrokes[i]);
        best.ids[i] = rec.id;
        best.records[i] = rec;
        if (rec.id > best.maxId) best.maxId = rec.id;
      }
      best.cursor = end;
      if (best.cursor >= best.rawStrokes.length) {
        ingestQueue.delete(best.key);
        finalizeIngestedTile(best);
      }
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : now) - start;
      if (elapsed >= budgetMs) break;
    }
    return ingestQueue.size > 0;
  }

  function enqueueFetch(cid, z, x, y, priority, distSq, res) {
    const key = tileKey(cid, z, x, y);
    if (hasFresh(key)) return dataTiles.get(key);
    if (ingestQueue.has(key)) {
      const job = ingestQueue.get(key);
      if (priority < job.priority) job.priority = priority;
      job.res = res;
      return null;
    }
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
    if (typeof cid === 'string') { // nobody has drawn on this face yet
      enqueueReceivedTile({ key, cid, z, x, y, priority, distSq, res }, null, { complete: true });
      if (onTileReady) onTileReady();
      return dataTiles.get(key) || null;
    }
    fetchQueue.set(key, { key, cid, z, x, y, priority, distSq, res });
    return null;
  }

  function enqueueReceivedTile(best, meta, tileData) {
    let rawStrokes = Array.isArray(tileData.strokes) ? tileData.strokes : [];
    let complete = Boolean(tileData.complete);
    const extra = extraFor && extraFor(best.cid);
    if (extra) {
      const box = tileBoxCoords(best.z, best.x, best.y);
      const added = [];
      for (const s of extra) {
        if (!boxesOverlap(s._bbox, box)) continue;
        if (s._bbox.extent * (2 ** best.z) < 0.5) complete = false; else added.push(s);
      }
      if (added.length > 0) rawStrokes = rawStrokes.concat(added).sort((a, b) => a.id - b.id);
    }
    // If most strokes are already deduplicated in strokeStore, ingest synchronously in <0.2 ms!
    let newStrokeCount = 0;
    for (let i = 0; i < rawStrokes.length; i++) {
      if (!strokeStore.has(rawStrokes[i].id)) newStrokeCount++;
    }
    const job = {
      key: best.key, cid: best.cid, z: best.z, x: best.x, y: best.y,
      priority: meta ? meta.priority : best.priority,
      distSq: best.distSq,
      res: meta ? meta.res : best.res,
      rawStrokes,
      ids: packIds(rawStrokes.map((s) => s.id)),
      records: new Array(rawStrokes.length),
      cursor: 0,
      maxId: 0,
      complete,
      serverEchoes: Array.isArray(tileData.echoes) ? tileData.echoes : [],
      rev: tileData.rev ?? 0,
    };
    if (newStrokeCount <= INGEST_CHUNK_THRESHOLD) {
      for (let i = 0; i < rawStrokes.length; i++) {
        const rec = strokeStore.retain(rawStrokes[i]);
        job.ids[i] = rec.id;
        job.records[i] = rec;
        if (rec.id > job.maxId) job.maxId = rec.id;
      }
      job.cursor = rawStrokes.length;
      finalizeIngestedTile(job);
    } else {
      ingestQueue.set(best.key, job);
    }
  }

  function pumpFetches() {
    if (retryTimer) return;
    // Batch all queued priority-0 visible tiles for the same (cid, z) into 1 deduplicated binary HTTP request!
    if (fetchTileBatchFn && inflight.size < VISIBLE_FETCH_SLOTS && fetchQueue.size >= 2) {
      const visibleGroup = [];
      let groupCid = null;
      let groupZ = null;
      for (const item of fetchQueue.values()) {
        if (item.priority !== 0) continue;
        if (groupCid === null) { groupCid = item.cid; groupZ = item.z; }
        if (item.cid === groupCid && item.z === groupZ && visibleGroup.length < 16) {
          visibleGroup.push(item);
        }
      }
      if (visibleGroup.length >= 2) {
        const ctrl = new AbortController();
        const batchItems = [];
        for (let i = 0; i < visibleGroup.length; i++) {
          const it = visibleGroup[i];
          fetchQueue.delete(it.key);
          if (hasFresh(it.key) || inflight.has(it.key) || ingestQueue.has(it.key)) continue;
          inflight.set(it.key, { ctrl, z: it.z, x: it.x, y: it.y, priority: it.priority, res: it.res });
          batchItems.push(it);
        }
        if (batchItems.length > 0) {
          const byCoord = new Map(batchItems.map((it) => [`${it.x}:${it.y}`, it]));
          fetchTileBatchFn(groupCid, groupZ, batchItems, ctrl.signal).then((res) => {
            const metas = new Map();
            for (const it of batchItems) {
              metas.set(it.key, inflight.get(it.key));
              inflight.delete(it.key);
            }
            if (groupCid !== canvasId || !res || !res.ok || !Array.isArray(res.data)) {
              if (groupCid === canvasId) noteFetchFailure(ctrl);
              pumpFetches();
              return;
            }
            for (let i = 0; i < res.data.length; i++) {
              const entry = res.data[i];
              const it = byCoord.get(`${entry.x}:${entry.y}`);
              if (it && entry.tile) enqueueReceivedTile(it, metas.get(it.key), entry.tile);
            }
            if (onTileReady) onTileReady();
            pumpFetches();
          }).catch(() => {
            for (const it of batchItems) {
              if (inflight.get(it.key)?.ctrl === ctrl) inflight.delete(it.key);
            }
            noteFetchFailure(ctrl);
            pumpFetches();
          });
        }
      }
    }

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
      if (hasFresh(best.key) || inflight.has(best.key) || ingestQueue.has(best.key)) continue;

      const ctrl = new AbortController();
      inflight.set(best.key, { ctrl, z: best.z, x: best.x, y: best.y, priority: best.priority, res: best.res });

      fetchTileFn(best.cid, best.z, best.x, best.y, ctrl.signal).then((res) => {
        const meta = inflight.get(best.key);
        inflight.delete(best.key);
        if (best.cid !== canvasId || !res || !res.ok || !res.data) {
          if (best.cid === canvasId) noteFetchFailure(ctrl);
          pumpFetches();
          return;
        }
        enqueueReceivedTile(best, meta, res.data);
        if (onTileReady) onTileReady();
        pumpFetches();
      }).catch(() => {
        if (inflight.get(best.key)?.ctrl === ctrl) inflight.delete(best.key);
        noteFetchFailure(ctrl);
        pumpFetches();
      });
    }
  }

  function pruneStaleQueues(z, x0, x1, y0, y1) {
    for (const [k, item] of fetchQueue) {
      if (item.priority > 0 && Math.abs(item.z - z) > 1) fetchQueue.delete(k);
    }
    for (const [k, job] of ingestQueue) {
      if (Math.abs(job.z - z) > 1) {
        ingestQueue.delete(k);
        strokeStore.releaseList(job.ids.subarray(0, job.cursor));
      }
    }
    const staleByCtrl = new Map();
    const keepCtrls = new Set();
    for (const [k, inf] of inflight) {
      const farZoom = Math.abs(inf.z - z) > 1;
      const farPan = inf.z === z && (inf.x < x0 - 3 || inf.x > x1 + 3 || inf.y < y0 - 3 || inf.y > y1 + 3);
      if (farZoom || farPan) {
        let arr = staleByCtrl.get(inf.ctrl);
        if (!arr) { arr = []; staleByCtrl.set(inf.ctrl, arr); }
        arr.push(k);
      } else {
        keepCtrls.add(inf.ctrl);
      }
    }
    for (const [ctrl, keys] of staleByCtrl) {
      if (keepCtrls.has(ctrl)) continue;
      ctrl.abort();
      for (let i = 0; i < keys.length; i++) inflight.delete(keys[i]);
    }
  }

  function drainRasterQueue(now, isMoving, minBudgetBytes) {
    if (!activeRasterJob && rasterQueue.size === 0) return false;
    const budgetMs = isMoving ? 3.5 : 5;
    const nowFn = typeof performance !== 'undefined' ? () => performance.now() : () => now;
    const start = nowFn();
    const deadline = start > 0 ? start + budgetMs : 0;
    const noFade = isReducedMotion();
    let rendered = 0;

    const commitJob = (meta) => {
      const existing = rasterPool.get(meta.key);
      const shouldFade = !noFade && meta.fromFallback && !existing && meta.priority === 0;
      rasterPool.put(meta.key, {
        key: meta.key, z: meta.tile.z, x: meta.tile.x, y: meta.tile.y, res: meta.res,
        canvas: meta.isNsfwLayer ? null : meta.canvas,
        nsfwCanvas: meta.isNsfwLayer ? meta.canvas : null,
        fadeStart: shouldFade ? now : 0, rev: meta.tile.rev,
      });
      fallbackSeen.delete(meta.key);
      rendered++;
    };

    if (activeRasterJob) {
      const tile = dataTiles.get(activeRasterJob.key);
      if (!tile || tile.empty || tile.rev !== activeRasterJob.rev || tile.strokeIds !== activeRasterJob.strokeIds) {
        dropActiveRasterJob();
      } else {
        const done = stepRasterJob(activeRasterJob.job, deadline);
        if (done) {
          const finished = activeRasterJob;
          activeRasterJob = null;
          commitJob(finished);
        } else {
          return true;
        }
      }
    }

    while (rasterQueue.size > 0) {
      let best = null;
      for (const item of rasterQueue.values()) {
        if (!best || item.priority < best.priority
          || (item.priority === best.priority && item.distSq < best.distSq)) {
          best = item;
        }
      }
      if (!best) break;
      if (isMoving && best.priority > 0) break;
      const elapsed = nowFn() - start;
      if (rendered > 0 && (isMoving || elapsed >= budgetMs)) break;
      if (best.priority > 0 && elapsed >= budgetMs * 0.85) break;

      rasterQueue.delete(best.key);
      const tile = dataTiles.get(best.key);
      if (!tile || tile.empty) continue;

      const allStrokes = resolveTimeFilteredStrokes(tile);
      const { sfw, nsfw, hasNsfw } = splitByServerFlag(allStrokes);
      const isNsfwLayer = hasNsfw && !nsfwEnabled;
      const targetStrokes = isNsfwLayer ? mergeSfwAndNsfwLayers(sfw, nsfw) : sfw;
      const canvas = rasterPool.acquireCanvas(best.res);
      const job = createRasterJob(tile, best.res, targetStrokes, canvas);
      const meta = {
        key: best.key, tile, rev: tile.rev, strokeIds: tile.strokeIds, res: best.res,
        priority: best.priority, fromFallback: best.fromFallback,
        isNsfwLayer, canvas, staging: true, job,
      };
      if (!job.done && !stepRasterJob(job, deadline)) {
        activeRasterJob = meta;
        break;
      }
      commitJob(meta);
    }

    rasterPool.evictToBudget(lastProtectedKeys, minBudgetBytes, lastViewZ);
    return Boolean(activeRasterJob) || rasterQueue.size > 0;
  }

  function prefetchView(targetX, targetY, targetZ, vw, vh, dpr = 1) {
    if (canvasId == null || vw <= 0 || vh <= 0) return;
    const res = pickTileResolution(dpr);
    for (const t of planViewTargets(targetX, targetY, targetZ, vw, vh)) {
      enqueueFetch(canvasId, t.z, t.x, t.y, t.priority, t.distSq, res);
    }
    pumpFetches();
  }

  function setCanvasId(id, { clearCache = false } = {}) {
    if (canvasId === id && !clearCache) return;
    canvasId = id;
    settled = false;
    for (const inf of inflight.values()) inf.ctrl.abort();
    inflight.clear();
    fetchQueue.clear();
    for (const job of ingestQueue.values()) strokeStore.releaseList(job.ids.subarray(0, job.cursor));
    ingestQueue.clear();
    dropActiveRasterJob();
    rasterQueue.clear();
    fallbackSeen.clear();
    lastProtectedKeys.clear();
    prevRenderedZ = null;
    transition = null;
    lastCam = null;
    // Retain multi-sheet dataTiles/strokeStore/rasterPool across face switches for instant (<1 ms) revisits!
    if (id == null || clearCache) {
      dataTiles.clear();
      strokeStore.clear();
      rasterPool.clear();
      maxTimeMs = null;
    }
  }

  function protectLayerBounds(layerZ, camera, vw, vh, protectedKeys) {
    const tw = TILE_PX / (2 ** layerZ);
    const tl = camera.screenToWorld(0, 0, vw, vh);
    const br = camera.screenToWorld(vw, vh, vw, vh);
    for (let ty = Math.floor(tl.y / tw); ty <= Math.floor(br.y / tw); ty++) {
      for (let tx = Math.floor(tl.x / tw); tx <= Math.floor(br.x / tw); tx++) {
        protectedKeys.add(tileKey(canvasId, layerZ, tx, ty));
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
      const fromZ = (transition && !transition.ready) ? transition.fromZ : prevRenderedZ;
      // After a big jump the old layer would be millions of specks (or one blurry patch): start fresh.
      const near = fromZ !== z && Math.abs(fromZ - z) <= MAX_LAYER_GAP;
      transition = near ? { fromZ, toZ: z, waitStart: now, startTime: 0, ready: false } : null;
    } else if (noFade) {
      transition = null;
    }

    lastViewZ = z;
    lastViewBounds = { z, x0, x1, y0, y1 };

    let keepAnimating = drainIngestQueue(now, isMoving);

    const protectedKeys = new Set();
    const visibleItems = [];
    let nonEmptyVisible = 0;
    let allVisibleReady = true;
    let unfinished = false; // half painted, or something newer is on its way

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const rect = tilePixelRect(tx, ty, tileWorld, camera, vw, vh, dpr);
        if (rect.w <= 0 || rect.h <= 0) continue;
        const key = tileKey(canvasId, z, tx, ty);
        const distSq = (tx + 0.5 - cxTile) ** 2 + (ty + 0.5 - cyTile) ** 2;
        protectedKeys.add(key);

        let dataTile = dataTiles.get(key);
        if (!dataTile && !ingestQueue.has(key)) dataTile = trySynthesizeFromAncestor(canvasId, z, tx, ty);
        if (dataTile && dataTile.stale) { enqueueFetch(canvasId, z, tx, ty, 0, distSq, res); unfinished = true; }

        if (dataTile) {
          touchDataTile(key, dataTile);
          if (!dataTile.empty) {
            nonEmptyVisible++;
            const raster = rasterPool.get(key);
            const activeMatch = activeRasterJob && activeRasterJob.key === key && activeRasterJob.res === res;
            if (activeMatch) unfinished = true;
            if (!activeMatch && (!raster || raster.res !== res || !pickLayerCanvas(raster))) {
              enqueueRaster(key, 0, distSq, res, !transition && !raster && fallbackSeen.has(key));
              allVisibleReady = false;
            }
          }
        } else {
          enqueueFetch(canvasId, z, tx, ty, 0, distSq, res);
          allVisibleReady = false;
        }

        const readyRaster = rasterPool.get(key);
        const needsFallback = Boolean(transition) || !dataTile || (!dataTile.empty && (!readyRaster || readyRaster.fadeStart > 0));
        if (needsFallback && z > Z_MIN) {
          protectedKeys.add(tileKey(canvasId, z - 1, Math.floor(tx / 2), Math.floor(ty / 2)));
        }
        visibleItems.push({ tx, ty, key, rect, dataTile });
      }
    }

    if (transition) protectLayerBounds(transition.fromZ, camera, vw, vh, protectedKeys);

    lastProtectedKeys = protectedKeys;
    const minBudgetBytes = Math.max(4, nonEmptyVisible + 4) * res * res * 4;
    if (drainRasterQueue(now, isMoving, minBudgetBytes)) keepAnimating = true;

    if (transition && !transition.ready) {
      let allReady = true;
      for (let i = 0; i < visibleItems.length; i++) {
        const it = visibleItems[i];
        const dt = it.dataTile || dataTiles.get(it.key);
        if (!dt || (!dt.empty && !rasterPool.has(it.key))) { allReady = false; break; }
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

    const comp = compositeVisibleTiles({
      ctx, canvasId, z, camera, vw, vh, dpr, now,
      visibleItems, transition, dataTiles, rasterPool, fallbackSeen, pickLayerCanvas,
    });
    transition = comp.transition;
    if (comp.keepAnimating) keepAnimating = true;
    settled = allVisibleReady && !unfinished && !comp.keepAnimating && !transition;

    prevRenderedZ = z;
    pruneStaleQueues(z, x0, x1, y0, y1);
    if (!isMoving && allVisibleReady && lastCam && fetchQueue.size === 0 && inflight.size === 0 && ingestQueue.size === 0 && rasterQueue.size === 0) {
      for (const t of planPrefetchTargets(camera, z, x0, x1, y0, y1, vw, vh, lastCam, now)) {
        enqueueFetch(canvasId, t.z, t.x, t.y, t.priority, t.distSq, res);
      }
    }
    lastCam = { x: camera.x, y: camera.y, z: camera.z, t: now };
    pumpFetches();
    return keepAnimating;
  }

  function isTileVisible(tile) {
    return Boolean(lastViewBounds && tile.z === lastViewBounds.z
      && tile.x >= lastViewBounds.x0 && tile.x <= lastViewBounds.x1
      && tile.y >= lastViewBounds.y0 && tile.y <= lastViewBounds.y1);
  }

  const mutCtx = () => ({
    canvasId,
    dataTiles,
    strokeStore,
    rasterPool,
    resolveStrokes,
    isTileVisible,
    rasterizeDualLayers,
    getMaxTime: () => maxTimeMs,
  });

  return {
    setCanvasId,
    isSettled: () => canvasId == null || settled, // the last picture had everything in it
    setNsfwFilterEnabled,
    isNsfwFilterEnabled: () => nsfwEnabled,
    setMaxTime,
    getMaxTime: () => maxTimeMs,
    drawVisible,
    prefetchView,
    applyStroke(stroke, bbox) {
      journal.noteStroke(canvasId, stroke, bbox);
      return applyStrokeToTiles(mutCtx(), stroke, bbox);
    },
    setExtra(fn) { extraFor = fn; },
    // Many strokes at once: each tile is painted once, and keeps its picture until then.
    addStrokes(strokes) {
      for (const tile of addStrokesToTiles(mutCtx(), strokes)) {
        const raster = rasterPool.get(tile.key);
        if (raster && isTileVisible(tile)) enqueueRaster(tile.key, 0, 0, raster.res, false);
        else rasterPool.remove(tile.key);
      }
    },
    applyRemove(ids, bboxes) {
      journal.noteRemoved(ids);
      return applyRemoveToTiles(mutCtx(), ids, bboxes);
    },
    applyRestore(strokes, bboxes) {
      strokes.forEach((s, i) => journal.noteStroke(canvasId, s, bboxes && bboxes[i]));
      return applyRestoreToTiles(mutCtx(), strokes, bboxes);
    },
    applyFlags(updates, bboxes) {
      journal.noteFlags(updates);
      dropActiveRasterJob();
      return applyFlagsToTiles(mutCtx(), updates, bboxes);
    },
    // After a lost connection nothing cached can be trusted: keep showing it, but ask for it again.
    markStale() {
      journal.clear();
      for (const tile of dataTiles.values()) tile.stale = true;
    },
    // Something changed on a sheet that is not on screen; its cached tiles there are out of date.
    noteOtherSheet(sheetId, bboxes) {
      for (const tile of dataTiles.values()) {
        if (tile.canvasId !== sheetId || tile.stale) continue;
        const tb = bboxes && bboxes.length > 0 ? tileBoxCoords(tile.z, tile.x, tile.y) : null;
        if (!tb || bboxes.some((b) => boxesOverlap(b, tb))) tile.stale = true;
      }
    },
    trimMemory() {
      dropActiveRasterJob();
      rasterQueue.clear();
      rasterPool.trim(null);
    },
    getLoadedStrokes() {
      if (canvasId == null) return [];
      const seenIds = new Set();
      const out = [];
      for (const tile of dataTiles.values()) {
        if (tile.canvasId !== canvasId) continue;
        const ids = tile.strokeIds;
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const s = strokeStore.get(id);
          // A 3D drawing seen on this face goes by its own number
          if (s) out.push(Number.isInteger(id) ? s : { ...s, id: Math.floor(id) });
        }
      }
      return out;
    },
    // The strokes this sheet has on the screen, oldest first, or null while some of them are still loading.
    // 3D drawings that are only seen on it are left out.
    getStrokesInSight() {
      const v = lastViewBounds;
      if (canvasId == null || !v) return null;
      const seen = new Map();
      for (let ty = v.y0; ty <= v.y1; ty++) {
        for (let tx = v.x0; tx <= v.x1; tx++) {
          const tile = dataTiles.get(tileKey(canvasId, v.z, tx, ty));
          if (!tile || tile.stale) return null;
          for (const id of tile.strokeIds) {
            if (!Number.isInteger(id) || seen.has(id)) continue;
            const s = strokeStore.get(id);
            if (!s) return null;
            seen.set(id, s);
          }
        }
      }
      return [...seen.values()].sort((a, b) => a.id - b.id);
    },
    getStrokeRecords: () => strokeStore.values(),
    getStrokeCount: () => strokeStore.size(),
    getStrokeVersion: () => strokeStore.getVersion(),
    getVisibleEchoes: (camera, vw, vh) => collectTileEchoes(canvasId, dataTiles, camera, vw, vh, nsfwEnabled),
    getMemoryStats: () => ({
      dataTiles: dataTiles.size,
      strokes: strokeStore.getStats(),
      raster: rasterPool.getStats(),
      inflight: inflight.size,
      fetchQueued: fetchQueue.size,
      ingestQueued: ingestQueue.size,
      rasterQueued: rasterQueue.size,
    }),
  };
}
