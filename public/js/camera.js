// Camera pan/zoom math and shareable 3D (x, y, z) coordinate helpers.
// Bare page loads start at (0, 0, 0) (zoom = 2^0 = 1). Shared ?x=&y=&z= links jump directly there.

export const WORLD_MIN = -(2 ** 30);
export const WORLD_MAX = 2 ** 30;
export const Z_MIN = -12;
export const Z_MAX = 12;
export const ZOOM_MIN = 2 ** Z_MIN;
export const ZOOM_MAX = 2 ** Z_MAX;
export const DRAW_ZOOM_MIN = 2 ** -11;
export const DRAW_ZOOM_MAX = ZOOM_MAX;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function cleanNum(val, decimals) {
  const factor = 10 ** decimals;
  const rounded = Math.round(val * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return Number(normalized.toFixed(decimals)).toString();
}

export function parseCoordsFromSearch(search) {
  if (typeof search !== 'string' || !search) return null;
  const params = new URLSearchParams(search);
  const rawX = params.get('x');
  const rawY = params.get('y');
  const rawZ = params.get('z');
  if (rawX === null && rawY === null && rawZ === null) return null;

  const x = rawX === null || rawX.trim() === '' ? 0 : Number(rawX);
  const y = rawY === null || rawY.trim() === '' ? 0 : Number(rawY);
  const z = rawZ === null || rawZ.trim() === '' ? 0 : Number(rawZ);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;

  return {
    x: clamp(x, WORLD_MIN, WORLD_MAX),
    y: clamp(y, WORLD_MIN, WORLD_MAX),
    z: clamp(z, Z_MIN, Z_MAX),
  };
}

// `turn`: the volume is open and turned like this (a quaternion)
// `space`: inside a space, the id of its canvas
export function formatCoordsQuery({ x, y, z, s, f, turn, eye, space = null }) {
  const cz = clamp(Number.isFinite(z) ? z : 0, Z_MIN, Z_MAX);
  const zoom = 2 ** cz;
  const xyDec = clamp(Math.ceil(Math.log10(Math.max(1, zoom * 16))), 0, 4);
  const sx = cleanNum(clamp(Number.isFinite(x) ? x : 0, WORLD_MIN, WORLD_MAX), xyDec);
  const sy = cleanNum(clamp(Number.isFinite(y) ? y : 0, WORLD_MIN, WORLD_MAX), xyDec);
  const sz = cleanNum(cz, 3);
  const r = (turn ? `&r=${turn.map((n) => cleanNum(n, 5)).join('_')}` : '') + (eye ? `&e=${eye.map((n) => cleanNum(n, 5)).join('_')}` : '');
  const inside = space ? `&space=${space}` : '';
  if (typeof s === 'string' && s && s !== 'flat') {
    const sf = Number.isInteger(f) && f >= 0 ? f : 0;
    return `?s=${encodeURIComponent(s)}&f=${sf}&x=${sx}&y=${sy}&z=${sz}${r}${inside}`;
  }
  return `?x=${sx}&y=${sy}&z=${sz}${r}${inside}`;
}

export function buildShareUrl(baseHref, coords) {
  const url = new URL(baseHref);
  url.search = formatCoordsQuery(coords);
  url.hash = '';
  return url.toString();
}

export function createCamera() {
  const cam = { x: 0, y: 0, zoom: 1 };
  let animRaf = 0;
  let smoothZoom = null; // { targetZ, sx, sy, vw, vh, lastNow, onFrame }

  function stopAnim() {
    if (animRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animRaf);
    }
    animRaf = 0;
    smoothZoom = null;
  }

  function applyZoomAt(factor, sx, sy, vw, vh) {
    const nextZoom = clamp(cam.zoom * factor, ZOOM_MIN, ZOOM_MAX);
    if (nextZoom === cam.zoom) return false;
    const wx = cam.x + (sx - vw * 0.5) / cam.zoom;
    const wy = cam.y + (sy - vh * 0.5) / cam.zoom;
    cam.zoom = nextZoom;
    cam.x = wx - (sx - vw * 0.5) / cam.zoom;
    cam.y = wy - (sy - vh * 0.5) / cam.zoom;
    clampCam();
    return true;
  }

  function clampCam() {
    cam.x = clamp(cam.x, WORLD_MIN, WORLD_MAX);
    cam.y = clamp(cam.y, WORLD_MIN, WORLD_MAX);
    cam.zoom = clamp(cam.zoom, ZOOM_MIN, ZOOM_MAX);
  }

  function setView(x, y, z) {
    stopAnim();
    cam.x = clamp(Number.isFinite(x) ? x : 0, WORLD_MIN, WORLD_MAX);
    cam.y = clamp(Number.isFinite(y) ? y : 0, WORLD_MIN, WORLD_MAX);
    const cz = clamp(Number.isFinite(z) ? z : 0, Z_MIN, Z_MAX);
    cam.zoom = clamp(2 ** cz, ZOOM_MIN, ZOOM_MAX);
  }

  return {
    get x() { return cam.x; },
    get y() { return cam.y; },
    get zoom() { return cam.zoom; },
    get z() { return Math.log2(cam.zoom); },

    getCoords() {
      return { x: cam.x, y: cam.y, z: Math.log2(cam.zoom) };
    },

    setView,

    animateTo(targetX, targetY, targetZ, { onFrame, durationMs = 360 } = {}) {
      stopAnim();
      const tx = clamp(Number.isFinite(targetX) ? targetX : 0, WORLD_MIN, WORLD_MAX);
      const ty = clamp(Number.isFinite(targetY) ? targetY : 0, WORLD_MIN, WORLD_MAX);
      const tz = clamp(Number.isFinite(targetZ) ? targetZ : 0, Z_MIN, Z_MAX);
      const reduceMotion = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (reduceMotion || durationMs <= 0 || typeof requestAnimationFrame !== 'function') {
        setView(tx, ty, tz);
        if (onFrame) onFrame();
        return;
      }

      const sx = cam.x;
      const sy = cam.y;
      const sz = Math.log2(cam.zoom);
      const start = performance.now();

      function step(now) {
        const raw = Math.min(1, (now - start) / durationMs);
        const t = 1 - (1 - raw) ** 3;
        cam.x = sx + (tx - sx) * t;
        cam.y = sy + (ty - sy) * t;
        cam.zoom = clamp(2 ** (sz + (tz - sz) * t), ZOOM_MIN, ZOOM_MAX);
        clampCam();
        if (onFrame) onFrame();
        if (raw < 1) {
          animRaf = requestAnimationFrame(step);
        } else {
          animRaf = 0;
        }
      }
      animRaf = requestAnimationFrame(step);
    },

    screenToWorld(sx, sy, vw, vh) {
      return {
        x: cam.x + (sx - vw * 0.5) / cam.zoom,
        y: cam.y + (sy - vh * 0.5) / cam.zoom,
      };
    },

    worldToScreen(wx, wy, vw, vh) {
      return {
        x: (wx - cam.x) * cam.zoom + vw * 0.5,
        y: (wy - cam.y) * cam.zoom + vh * 0.5,
      };
    },

    panByScreen(dx, dy) {
      stopAnim();
      cam.x -= dx / cam.zoom;
      cam.y -= dy / cam.zoom;
      clampCam();
    },

    zoomAtScreen(factor, sx, sy, vw, vh) {
      stopAnim();
      return applyZoomAt(factor, sx, sy, vw, vh);
    },

    smoothZoomAtScreen(factor, sx, sy, vw, vh, { onFrame } = {}) {
      if (!(factor > 0) || !Number.isFinite(factor) || factor === 1) return false;
      const reduceMotion = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotion || typeof requestAnimationFrame !== 'function') {
        stopAnim();
        const changed = applyZoomAt(factor, sx, sy, vw, vh);
        if (changed && onFrame) onFrame();
        return changed;
      }

      const deltaZ = Math.log2(factor);
      const baseZ = smoothZoom ? smoothZoom.targetZ : Math.log2(cam.zoom);
      const nextTargetZ = clamp(baseZ + deltaZ, Z_MIN, Z_MAX);
      if (Math.abs(nextTargetZ - Math.log2(cam.zoom)) < 1e-5 && !smoothZoom) return false;

      if (!smoothZoom) {
        stopAnim();
        smoothZoom = {
          targetZ: nextTargetZ,
          sx,
          sy,
          vw,
          vh,
          lastNow: performance.now(),
          onFrame,
        };
        const step = (now) => {
          if (!smoothZoom) { animRaf = 0; return; }
          const dt = Math.min(50, Math.max(4, now - smoothZoom.lastNow));
          smoothZoom.lastNow = now;
          const curZ = Math.log2(cam.zoom);
          const diff = smoothZoom.targetZ - curZ;
          const done = Math.abs(diff) < 0.0015;
          const stepZ = done ? diff : diff * (1 - Math.exp(-dt / 42));
          applyZoomAt(2 ** stepZ, smoothZoom.sx, smoothZoom.sy, smoothZoom.vw, smoothZoom.vh);
          const cb = smoothZoom.onFrame;
          if (done) {
            smoothZoom = null;
            animRaf = 0;
          } else {
            animRaf = requestAnimationFrame(step);
          }
          if (cb) cb();
        };
        animRaf = requestAnimationFrame(step);
      } else {
        smoothZoom.targetZ = nextTargetZ;
        smoothZoom.sx = sx;
        smoothZoom.sy = sy;
        smoothZoom.vw = vw;
        smoothZoom.vh = vh;
        if (onFrame) smoothZoom.onFrame = onFrame;
      }
      return true;
    },

    home() {
      setView(0, 0, 0);
    },

    canDraw() {
      return cam.zoom >= DRAW_ZOOM_MIN && cam.zoom <= DRAW_ZOOM_MAX;
    },

    zoomDrawHint() {
      if (cam.zoom < DRAW_ZOOM_MIN) return 'Zoom in to draw';
      if (cam.zoom > DRAW_ZOOM_MAX) return 'Zoom out to draw';
      return null;
    },

    tileZoom() {
      const z = Math.floor(Math.log2(cam.zoom) + 0.62);
      return clamp(z, Z_MIN, Z_MAX);
    },
  };
}
