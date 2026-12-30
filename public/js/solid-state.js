// Per-solid, per-face sheet mapping, camera memory, and label helpers shared by live, gallery, and moderation views.

import { SOLIDS, faceCount, faceKey, parseFaceKey } from '../shared/solids.js';

const SOLID_NAMES = Object.freeze({
  flat: 'Flat',
  tetrahedron: 'Tetrahedron',
  cube: 'Cube',
  octahedron: 'Octahedron',
  dodecahedron: 'Dodecahedron',
  icosahedron: 'Icosahedron',
});

export function solidDisplayName(solid) {
  return Object.prototype.hasOwnProperty.call(SOLID_NAMES, solid) ? SOLID_NAMES[solid] : 'Flat';
}

export function formatFaceLabel(solid, faceIndex) {
  if (!solid || solid === 'flat') return '';
  const name = solidDisplayName(solid);
  if (!faceIndex) return `${name} · Front`;
  return `${name} · ${faceIndex + 1} of ${faceCount(solid)}`;
}

export function formatFaceKeyLabel(key) {
  if (!key) return 'Origin';
  const parsed = parseFaceKey(key);
  if (!parsed) return 'Origin';
  return formatFaceLabel(parsed.solid, parsed.face);
}

export function parseSolidFromSearch(search) {
  if (typeof search !== 'string' || !search) return { solid: 'flat', face: 0 };
  const params = new URLSearchParams(search);
  const s = params.get('s');
  if (!s || !SOLIDS.includes(s)) return { solid: 'flat', face: 0 };
  const rawF = params.get('f');
  if (rawF === null || rawF === '') return { solid: s, face: 0 };
  if (!/^(0|[1-9][0-9]?)$/.test(rawF)) return { solid: 'flat', face: 0 };
  const f = Number(rawF);
  if (!Number.isInteger(f) || f < 0 || f >= faceCount(s)) return { solid: 'flat', face: 0 };
  return { solid: s, face: f };
}

export function createSolidState(initial = { solid: 'flat', face: 0 }) {
  let rootId = null;
  let solid = SOLIDS.includes(initial.solid) ? initial.solid : 'flat';
  let faceIndex = solid === 'flat' ? 0 : Math.max(0, Math.min(faceCount(solid) - 1, initial.face || 0));
  const sheetMap = new Map(); // faceKey -> sheetId
  const cameras = new Map(); // sheetKey ('origin' | faceKey) -> { x, y, z }

  function sheetKeyFor(s, f) {
    if (!s || s === 'flat' || !f) return 'origin';
    return faceKey(s, f) || 'origin';
  }

  function setRootCanvas(canvas) {
    const nextRootId = canvas ? canvas.id : null;
    if (rootId !== nextRootId) {
      rootId = nextRootId;
      sheetMap.clear();
      cameras.clear();
    } else {
      sheetMap.clear();
    }
    if (canvas && Array.isArray(canvas.sheets)) {
      for (const sh of canvas.sheets) {
        if (sh && sh.face && Number.isInteger(sh.id)) sheetMap.set(sh.face, sh.id);
      }
    }
  }

  function registerSheet(face, id) {
    if (face && Number.isInteger(id)) sheetMap.set(face, id);
  }

  function saveCamera(cam, s = solid, f = faceIndex) {
    if (!cam) return;
    const c = cam.getCoords ? cam.getCoords() : { x: cam.x, y: cam.y, z: cam.z ?? Math.log2(cam.zoom || 1) };
    cameras.set(sheetKeyFor(s, f), { x: c.x, y: c.y, z: c.z });
  }

  function getSavedCamera(s, f) {
    return cameras.get(sheetKeyFor(s, f)) || { x: 0, y: 0, z: 0 };
  }

  function activeFaceKey() {
    return solid === 'flat' ? null : faceKey(solid, faceIndex);
  }

  function sheetIdFor(s, f) {
    if (rootId == null) return null;
    if (!s || s === 'flat' || !f) return rootId;
    const k = faceKey(s, f);
    return k ? (sheetMap.get(k) ?? null) : rootId;
  }

  function activeSheetId() {
    return sheetIdFor(solid, faceIndex);
  }

  function setSolid(nextSolid, camera, targetFace = 0) {
    const cleanSolid = SOLIDS.includes(nextSolid) ? nextSolid : 'flat';
    const nextFace = cleanSolid === 'flat' ? 0 : Math.max(0, Math.min(faceCount(cleanSolid) - 1, targetFace));
    const prevKey = sheetKeyFor(solid, faceIndex);
    const nextKey = sheetKeyFor(cleanSolid, nextFace);
    if (camera) saveCamera(camera, solid, faceIndex);
    solid = cleanSolid;
    faceIndex = nextFace;
    if (camera && prevKey !== nextKey) {
      const saved = getSavedCamera(solid, faceIndex);
      camera.setView(saved.x, saved.y, saved.z);
    }
    return prevKey !== nextKey;
  }

  function setFace(nextFace, camera) {
    if (solid === 'flat') return false;
    const clamped = Math.max(0, Math.min(faceCount(solid) - 1, nextFace));
    if (clamped === faceIndex) return false;
    if (camera) saveCamera(camera, solid, faceIndex);
    faceIndex = clamped;
    if (camera) {
      const saved = getSavedCamera(solid, faceIndex);
      camera.setView(saved.x, saved.y, saved.z);
    }
    return true;
  }

  function isForActiveSheet(eventCanvasId) {
    if (eventCanvasId == null) return true;
    const sid = activeSheetId();
    return sid != null && eventCanvasId === sid;
  }

  return {
    get rootId() { return rootId; },
    get solid() { return solid; },
    get faceIndex() { return faceIndex; },
    setRootCanvas,
    registerSheet,
    saveCamera,
    getSavedCamera,
    activeFaceKey,
    activeSheetId,
    sheetIdFor,
    setSolid,
    setFace,
    isForActiveSheet,
    getFaceLabel: () => formatFaceLabel(solid, faceIndex),
    getShareSolid: () => (solid === 'flat' ? null : solid),
    getShareFace: () => (solid === 'flat' ? 0 : faceIndex),
  };
}
