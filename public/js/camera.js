// Camera pan/zoom math. Always starts at (0, 0), zoom 1. Never persisted.

export const WORLD_MIN = -(2 ** 30);
export const WORLD_MAX = 2 ** 30;
export const ZOOM_MIN = 2 ** -12;
export const ZOOM_MAX = 2 ** 10;
export const DRAW_ZOOM_MIN = 2 ** -2;
export const DRAW_ZOOM_MAX = 2 ** 8;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function createCamera() {
  const cam = { x: 0, y: 0, zoom: 1 };

  function clampCam() {
    cam.x = clamp(cam.x, WORLD_MIN, WORLD_MAX);
    cam.y = clamp(cam.y, WORLD_MIN, WORLD_MAX);
    cam.zoom = clamp(cam.zoom, ZOOM_MIN, ZOOM_MAX);
  }

  return {
    get x() { return cam.x; },
    get y() { return cam.y; },
    get zoom() { return cam.zoom; },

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
      cam.x -= dx / cam.zoom;
      cam.y -= dy / cam.zoom;
      clampCam();
    },

    zoomAtScreen(factor, sx, sy, vw, vh) {
      const nextZoom = clamp(cam.zoom * factor, ZOOM_MIN, ZOOM_MAX);
      if (nextZoom === cam.zoom) return false;
      const wx = cam.x + (sx - vw * 0.5) / cam.zoom;
      const wy = cam.y + (sy - vh * 0.5) / cam.zoom;
      cam.zoom = nextZoom;
      cam.x = wx - (sx - vw * 0.5) / cam.zoom;
      cam.y = wy - (sy - vh * 0.5) / cam.zoom;
      clampCam();
      return true;
    },

    home() {
      cam.x = 0;
      cam.y = 0;
      cam.zoom = 1;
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
      const z = Math.round(Math.log2(cam.zoom));
      return clamp(z, -12, 10);
    },
  };
}
