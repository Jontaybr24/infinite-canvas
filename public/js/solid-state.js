// Per-solid, per-face sheet mapping, camera memory, and label helpers.
import { SOLIDS, faceCount, faceKey, parseFaceKey } from '../shared/solids.js';

const NAMES = { flat: 'Flat', tetrahedron: 'Tetrahedron', cube: 'Cube', octahedron: 'Octahedron', dodecahedron: 'Dodecahedron', icosahedron: 'Icosahedron' };
export const solidDisplayName = (s) => (Object.prototype.hasOwnProperty.call(NAMES, s) ? NAMES[s] : 'Flat');
export const formatFaceLabel = (s, fi) => (!s || s === 'flat' ? '' : (!fi ? `${solidDisplayName(s)} · Front` : `${solidDisplayName(s)} · ${fi + 1} of ${faceCount(s)}`));
export function formatFaceKeyLabel(key) {
  const p = key ? parseFaceKey(key) : null;
  return p ? formatFaceLabel(p.solid, p.face) : 'Origin';
}

export function parseSolidFromSearch(search) {
  if (typeof search !== 'string' || !search) return { solid: 'flat', face: 0 };
  const p = new URLSearchParams(search), s = p.get('s');
  if (!s || !SOLIDS.includes(s)) return { solid: 'flat', face: 0 };
  const rf = p.get('f');
  if (rf === null || rf === '') return { solid: s, face: 0 };
  if (!/^(0|[1-9][0-9]?)$/.test(rf)) return { solid: 'flat', face: 0 };
  const f = Number(rf);
  return f >= 0 && f < faceCount(s) ? { solid: s, face: f } : { solid: 'flat', face: 0 };
}

export function createSolidState(initial = { solid: 'flat', face: 0 }) {
  let rootId = null;
  let solid = SOLIDS.includes(initial.solid) ? initial.solid : 'flat';
  let faceIndex = solid === 'flat' ? 0 : Math.max(0, Math.min(faceCount(solid) - 1, initial.face || 0));
  const sheetMap = new Map(), cameras = new Map();
  const keyFor = (s, f) => (!s || s === 'flat' || !f ? 'origin' : (faceKey(s, f) || 'origin'));

  function setRootCanvas(canvas) {
    const next = canvas ? canvas.id : null;
    if (rootId !== next) { rootId = next; cameras.clear(); }
    sheetMap.clear();
    if (canvas && Array.isArray(canvas.sheets)) {
      for (const sh of canvas.sheets) if (sh && sh.face && Number.isInteger(sh.id)) sheetMap.set(sh.face, sh.id);
    }
  }
  function saveCamera(cam, s = solid, f = faceIndex) {
    if (!cam) return;
    const c = cam.getCoords ? cam.getCoords() : { x: cam.x, y: cam.y, z: cam.z ?? Math.log2(cam.zoom || 1) };
    cameras.set(keyFor(s, f), { x: c.x, y: c.y, z: c.z });
  }
  const getSavedCamera = (s, f) => cameras.get(keyFor(s, f)) || { x: 0, y: 0, z: 0 };
  const activeFaceKey = () => (solid === 'flat' ? null : faceKey(solid, faceIndex));
  const sheetIdFor = (s, f) => (rootId == null ? null : (!s || s === 'flat' || !f ? rootId : (sheetMap.get(faceKey(s, f)) ?? null)));
  const activeSheetId = () => sheetIdFor(solid, faceIndex);

  function setSolid(nextSolid, cam, targetFace = 0) {
    const cs = SOLIDS.includes(nextSolid) ? nextSolid : 'flat';
    const nf = cs === 'flat' ? 0 : Math.max(0, Math.min(faceCount(cs) - 1, targetFace));
    const prevK = keyFor(solid, faceIndex), nextK = keyFor(cs, nf);
    if (cam) saveCamera(cam, solid, faceIndex);
    solid = cs; faceIndex = nf;
    if (cam && prevK !== nextK) { const sv = getSavedCamera(solid, faceIndex); cam.setView(sv.x, sv.y, sv.z); }
    return prevK !== nextK;
  }
  function setFace(nf, cam) {
    if (solid === 'flat') return false;
    const cl = Math.max(0, Math.min(faceCount(solid) - 1, nf));
    if (cl === faceIndex) return false;
    if (cam) saveCamera(cam, solid, faceIndex);
    faceIndex = cl;
    if (cam) { const sv = getSavedCamera(solid, faceIndex); cam.setView(sv.x, sv.y, sv.z); }
    return true;
  }

  return {
    get rootId() { return rootId; },
    get solid() { return solid; },
    get faceIndex() { return faceIndex; },
    setRootCanvas,
    registerSheet(face, id) { if (face && Number.isInteger(id)) sheetMap.set(face, id); },
    saveCamera, getSavedCamera, activeFaceKey, activeSheetId, sheetIdFor, setSolid, setFace,
    isForActiveSheet(cid) { return cid == null ? true : (activeSheetId() != null && cid === activeSheetId()); },
    getFaceLabel: () => formatFaceLabel(solid, faceIndex),
    getShareSolid: () => (solid === 'flat' ? null : solid),
    getShareFace: () => (solid === 'flat' ? 0 : faceIndex),
  };
}
