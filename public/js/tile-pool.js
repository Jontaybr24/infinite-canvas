// Byte-budgeted raster tile bitmap cache with recyclable canvas pooling and deterministic GPU cleanup.

export function defaultRasterBudgetBytes() {
  const mem = typeof navigator !== 'undefined' ? Number(navigator.deviceMemory) : NaN;
  if (Number.isFinite(mem) && mem <= 2) return 24 * 1024 * 1024;
  if (Number.isFinite(mem) && mem <= 4) return 40 * 1024 * 1024;
  return 96 * 1024 * 1024;
}

export function pickTileResolution(dpr = 1) {
  return dpr > 1.2 ? 768 : 512;
}

function defaultMakeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function releaseBacking(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function createRasterPool(opts = {}) {
  const maxBytes = opts.maxBytes ?? defaultRasterBudgetBytes();
  const maxIdlePerSize = opts.maxIdlePerSize ?? 6;
  const makeCanvas = opts.makeCanvas || defaultMakeCanvas;

  const entries = new Map(); // key -> { key, z, x, y, res, bytes, canvas, fadeStart, rev }
  const idleByRes = new Map(); // res -> canvas[]
  let activeBytes = 0;

  function acquireCanvas(res) {
    const bucket = idleByRes.get(res);
    if (bucket && bucket.length > 0) {
      const c = bucket.pop();
      if (c.width !== res || c.height !== res) {
        c.width = res;
        c.height = res;
      }
      return c;
    }
    return makeCanvas(res, res);
  }

  function recycleCanvas(canvas, res) {
    if (!canvas) return;
    let bucket = idleByRes.get(res);
    if (!bucket) {
      bucket = [];
      idleByRes.set(res, bucket);
    }
    if (bucket.length < maxIdlePerSize) {
      bucket.push(canvas);
    } else {
      releaseBacking(canvas);
    }
  }

  function drainIdle() {
    for (const bucket of idleByRes.values()) {
      for (let i = 0; i < bucket.length; i++) {
        releaseBacking(bucket[i]);
      }
      bucket.length = 0;
    }
    idleByRes.clear();
  }

  function get(key) {
    return entries.get(key) || null;
  }

  function has(key) {
    return entries.has(key);
  }

  function touch(key) {
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entries.set(key, entry);
    return entry;
  }

  function put(key, entry) {
    const prev = entries.get(key);
    if (prev) {
      entries.delete(key);
      activeBytes = Math.max(0, activeBytes - prev.bytes);
      if (prev.canvas !== entry.canvas) {
        recycleCanvas(prev.canvas, prev.res);
      }
      if (prev.nsfwCanvas && prev.nsfwCanvas !== entry.nsfwCanvas) {
        recycleCanvas(prev.nsfwCanvas, prev.res);
      }
    }
    const layers = (entry.canvas ? 1 : 0) + (entry.nsfwCanvas ? 1 : 0);
    entry.bytes = entry.res * entry.res * 4 * Math.max(1, layers);
    entries.set(key, entry);
    activeBytes += entry.bytes;
    return entry;
  }

  function remove(key) {
    const prev = entries.get(key);
    if (!prev) return false;
    entries.delete(key);
    activeBytes = Math.max(0, activeBytes - prev.bytes);
    recycleCanvas(prev.canvas, prev.res);
    if (prev.nsfwCanvas) recycleCanvas(prev.nsfwCanvas, prev.res);
    return true;
  }

  function evictToBudget(protectedKeys, minBudgetBytes = 0, currentZ = null) {
    const target = Math.max(maxBytes, minBudgetBytes);
    if (activeBytes <= target) return 0;

    let evicted = 0;
    // Pass 1: Prefer evicting tiles >= 2 zoom levels away from currentZ
    if (currentZ != null) {
      for (const [k, entry] of entries) {
        if (activeBytes <= target) break;
        if (protectedKeys && protectedKeys.has(k)) continue;
        if (Math.abs(entry.z - currentZ) >= 2) {
          remove(k);
          evicted++;
        }
      }
    }

    // Pass 2: Standard LRU eviction skipping protected keys
    if (activeBytes > target) {
      for (const k of entries.keys()) {
        if (activeBytes <= target) break;
        if (protectedKeys && protectedKeys.has(k)) continue;
        remove(k);
        evicted++;
      }
    }
    return evicted;
  }

  function trim(keepKeys) {
    let evicted = 0;
    for (const k of Array.from(entries.keys())) {
      if (keepKeys && keepKeys.has(k)) continue;
      remove(k);
      evicted++;
    }
    drainIdle();
    return evicted;
  }

  function clear() {
    for (const entry of entries.values()) {
      releaseBacking(entry.canvas);
      if (entry.nsfwCanvas) releaseBacking(entry.nsfwCanvas);
    }
    entries.clear();
    activeBytes = 0;
    drainIdle();
  }

  function getStats() {
    let idleCount = 0;
    for (const b of idleByRes.values()) idleCount += b.length;
    return {
      count: entries.size,
      activeBytes,
      idleCount,
      maxBytes,
    };
  }

  return {
    acquireCanvas,
    recycleCanvas,
    get,
    has,
    touch,
    put,
    remove,
    evictToBudget,
    trim,
    clear,
    drainIdle,
    getStats,
  };
}
