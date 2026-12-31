// Which shape and face is open, the sheet behind every face, camera memory and labels (no geometry here).

const SOLIDS_LIST = Object.freeze(['tetrahedron', 'cube', 'octahedron', 'dodecahedron', 'icosahedron']);
const FACE_COUNTS = Object.freeze({ flat: 1, tetrahedron: 4, cube: 6, octahedron: 8, dodecahedron: 12, icosahedron: 20 });
const OUTER_MIN = -11;
const FACE_KEY_RE = /^(tetrahedron|cube|octahedron|dodecahedron|icosahedron)-(front|[1-9][0-9]?)$/;

function faceCount(s) { return FACE_COUNTS[s] || 1; }
// Every face of a shape has a sheet of its own; only Flat uses the root sheet.
function faceKey(s, fi) {
  if (!FACE_COUNTS[s] || s === 'flat' || !(fi >= 0 && fi < FACE_COUNTS[s])) return null;
  return fi === 0 ? `${s}-front` : `${s}-${fi}`;
}
function parseFaceKey(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.match(FACE_KEY_RE);
  if (!m) return null;
  const f = m[2] === 'front' ? 0 : Number(m[2]);
  return f < FACE_COUNTS[m[1]] ? { solid: m[1], face: f } : null;
}

const NAMES = { flat: 'Flat', tetrahedron: 'Tetrahedron', cube: 'Cube', octahedron: 'Octahedron', dodecahedron: 'Dodecahedron', icosahedron: 'Icosahedron' };
export const solidDisplayName = (s) => (Object.prototype.hasOwnProperty.call(NAMES, s) ? NAMES[s] : 'Flat');
// Faces are numbered like a spindown die: 1 is the front and every number lies right beside the one before it.
// Only for people: keys and links keep the index. Where the index runs from neighbor to neighbor it is index + 1.
const FACE_NUMBERS = Object.freeze({
  octahedron: [1, 2, 4, 6, 7, 3, 5, 8],
  icosahedron: [1, 2, 5, 8, 10, 3, 4, 6, 7, 9, 11, 12, 14, 15, 17, 18, 19, 13, 16, 20],
});
export const faceNumber = (s, fi) => (Object.prototype.hasOwnProperty.call(FACE_NUMBERS, s) ? FACE_NUMBERS[s][fi] : fi + 1);
// The face with the next (1) or previous (-1) number
export function faceStep(s, fi, dir) {
  const n = faceCount(s);
  const wanted = ((faceNumber(s, fi) - 1 + dir + n) % n) + 1;
  for (let f = 0; f < n; f++) if (faceNumber(s, f) === wanted) return f;
  return fi;
}
export const formatFaceLabel = (s, fi) => (!s || s === 'flat' ? '' : `${solidDisplayName(s)} · Face ${faceNumber(s, fi || 0)}`);
export function formatFaceKeyLabel(key) {
  if (typeof key === 'string' && key.endsWith('-space')) return `${solidDisplayName(key.slice(0, -6))} · In the Air`;
  const p = key ? parseFaceKey(key) : null;
  return p ? formatFaceLabel(p.solid, p.face) : 'Flat';
}

export function parseSolidFromSearch(search) {
  if (typeof search !== 'string' || !search) return { solid: 'flat', face: 0 };
  const p = new URLSearchParams(search), s = p.get('s');
  if (!s || !SOLIDS_LIST.includes(s)) return { solid: 'flat', face: 0 };
  const rf = p.get('f');
  if (rf === null || rf === '') return { solid: s, face: 0 };
  if (!/^(0|[1-9][0-9]?)$/.test(rf)) return { solid: 'flat', face: 0 };
  const f = Number(rf);
  return f >= 0 && f < faceCount(s) ? { solid: s, face: f } : { solid: 'flat', face: 0 };
}

export function createSolidState(initial = { solid: 'flat', face: 0 }) {
  let rootId = null;
  let solid = SOLIDS_LIST.includes(initial.solid) ? initial.solid : 'flat';
  let faceIndex = solid === 'flat' ? 0 : Math.max(0, Math.min(faceCount(solid) - 1, initial.face || 0));
  const sheetMap = new Map(), cameras = new Map();
  const outer = new Map(); // sheet id -> zoom level of the outermost thing drawn on it
  const keyFor = (s, f) => faceKey(s, f) || 'flat';

  function setRootCanvas(canvas) {
    const next = canvas ? canvas.id : null;
    if (rootId !== next) { rootId = next; cameras.clear(); }
    sheetMap.clear();
    outer.clear();
    if (canvas && Number.isFinite(canvas.outerZ)) outer.set(canvas.id, canvas.outerZ);
    if (canvas && Array.isArray(canvas.sheets)) {
      for (const sh of canvas.sheets) if (sh && sh.face && Number.isInteger(sh.id)) {
        sheetMap.set(sh.face, sh.id);
        if (Number.isFinite(sh.outerZ)) outer.set(sh.id, sh.outerZ);
      }
    }
  }
  function saveCamera(cam, s = solid, f = faceIndex) {
    if (!cam) return;
    const c = cam.getCoords ? cam.getCoords() : { x: cam.x, y: cam.y, z: cam.z ?? Math.log2(cam.zoom || 1) };
    cameras.set(keyFor(s, f), { x: c.x, y: c.y, z: c.z });
  }
  const getSavedCamera = (s, f) => cameras.get(keyFor(s, f)) || { x: 0, y: 0, z: 0 };
  const activeFaceKey = () => (solid === 'flat' ? null : faceKey(solid, faceIndex));
  const sheetIdFor = (s, f) => (rootId == null ? null : (!s || s === 'flat' ? rootId : (sheetMap.get(faceKey(s, f)) ?? null)));
  // Where the outermost layer of a canvas is; 0 while nothing is drawn on it
  const outerZ = (s, f) => outer.get(sheetIdFor(s, f)) ?? 0;
  function noteStroke(sid, stroke) {
    if (!stroke || stroke.view || !(stroke.q > 0) || stroke.f) return;
    const z = Math.max(OUTER_MIN, -3 - Math.log2(stroke.q)); // q = 1 / (8 * zoom)
    if (!outer.has(sid) || z < outer.get(sid)) outer.set(sid, z);
  }
  const spaceSheetId = (s = solid) => sheetMap.get(`${s}-space`) ?? null; // marks of the 3D brush
  function keyOfSheet(sheetId) {
    for (const [key, id] of sheetMap) if (id === sheetId) return key;
    return null;
  }
  function placeOf(sheetId) {
    if (sheetId === rootId) return { solid: 'flat', face: 0 };
    return parseFaceKey(keyOfSheet(sheetId));
  }
  const activeSheetId = () => sheetIdFor(solid, faceIndex);

  function setSolid(nextSolid, cam, targetFace = 0) {
    const cs = SOLIDS_LIST.includes(nextSolid) ? nextSolid : 'flat';
    const nf = cs === 'flat' ? 0 : Math.max(0, Math.min(faceCount(cs) - 1, targetFace));
    const prevK = keyFor(solid, faceIndex), nextK = keyFor(cs, nf);
    if (cam) saveCamera(cam, solid, faceIndex);
    solid = cs; faceIndex = nf;
    if (cam && prevK !== nextK) { const sv = getSavedCamera(solid, faceIndex); cam.setView(sv.x, sv.y, sv.z); }
    return prevK !== nextK;
  }
  const setFace = (nf, cam) => (solid === 'flat' ? false : setSolid(solid, cam, nf));

  return {
    get rootId() { return rootId; },
    get solid() { return solid; },
    get faceIndex() { return faceIndex; },
    setRootCanvas,
    registerSheet(face, id) { if (face && Number.isInteger(id)) sheetMap.set(face, id); },
    saveCamera, getSavedCamera, activeFaceKey, activeSheetId, sheetIdFor, outerZ, noteStroke, spaceSheetId, keyOfSheet, placeOf, setSolid, setFace,
    isForActiveSheet(cid) { return cid == null ? true : (activeSheetId() != null && cid === activeSheetId()); },
    getFaceLabel: () => formatFaceLabel(solid, faceIndex),
    getShareSolid: () => (solid === 'flat' ? null : solid),
    getShareFace: () => (solid === 'flat' ? 0 : faceIndex),
  };
}
