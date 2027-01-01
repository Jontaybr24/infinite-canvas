// Loads the 3D views the first time they are needed and passes messages between them and the page: the
// volume (all canvases of one shape, seen from inside) and the dark space with all shapes. Until then a page
// only pays for the flat canvas.

import { LAYOUT_EVENT } from './hud-layout.js';

export function createSolidController({
  stageEl,
  camera,
  renderer,
  solidState,
  onBeforeLift,
  onLiftedChange,
  onLandFace,
  onSync,
  onMove = null, // the volume was moved: X, Y or Z changed
  spaces = null, // spaces.js
  goOut = () => false, // inside a space there are no other shapes: out of it instead
  spaceHost = null, // tools for the 3D brush; pages without it can only look
}) {
  let parts = null; // { space, volume, air, hud, ... }
  let loading = null;
  let lifted = false;
  let lastSpot = '';
  let tapHandler = null;
  let darkCorner = false;

  function sync() {
    const { space, volume, air, hud, spinner } = parts;
    air.sync();
    const free = volume.isFree;
    const { face } = volume;
    hud.sync({
      on: free || (space.isOn && !space.landing), focus: free ? volume.focus : null, last: solidState.solid, face,
      painting: air.on, isSpace: Boolean(spaces && spaces.here), plane: air.plane, depthText: `Z ${Math.round(air.depth * 100) || 0}`,
    });
    if (solidState.rootId == null || space.isOn) spinner.sync(null);
    else if (free) spinner.sync({ solid: volume.focus, face, free: true, mode: volume.flies ? 'fly' : 'free', live: volume.turn, canFly: parts.canFly() });
    else spinner.sync({ solid: solidState.solid, face: solidState.faceIndex, free: false, mode: 'face', live: null, canFly: parts.canFly() });
    const up = space.isOn || free; // a turn from face to face leaves the drawing tools where they are
    document.body.classList.toggle('in-space', space.isOn);
    document.body.classList.toggle('in-volume', free);
    document.body.classList.toggle('air-brush', air.on);
    if (lifted !== up) {
      lifted = up;
      if (onLiftedChange) onLiftedChange(lifted);
    }
    const spot = `${space.isOn}|${free}|${face}|${solidState.solid}`;
    if (spot !== lastSpot) { lastSpot = spot; if (onSync) onSync(); }
  }

  function load() {
    if (!loading) {
      loading = Promise.all([
        import('./face-textures.js'), import('./space-view.js'), import('./space-air.js'), import('./space-hud.js'), import('./space-controls.js'),
        import('./face-cast.js'), import('./volume-spinner.js'), import('./volume-view.js'), import('./volume-layers.js'), import('./volume-controls.js'),
        import('./dive-layer.js'), import('./leave-guard.js'), import('./volume-gl.js'),
      ]).then(([ft, sv, sa, sh, sc, fc, vs, vv, vl, vc, dl, lg, vg]) => {
        const textures = ft.createFaceTextures({
          onDirty: () => { if (parts && parts.space.isOn) renderer.scheduleDraw(); },
          getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
          getMaxTime: () => renderer.getMaxTime(),
        });
        let queued = false;
        const later = () => { // many small changes in one frame are one update of the bar
          if (queued || !parts) return;
          queued = true;
          queueMicrotask(() => { queued = false; if (parts) sync(); });
        };
        const redraw = () => renderer.scheduleDraw();
        const getFilter = () => ({ hideFlagged: renderer.isNsfwFilterEnabled(), maxTimeMs: renderer.getMaxTime() });
        const dives = dl.createDiveLayer({ solidState, onChange: redraw });
        const landed = () => { if (onLandFace) onLandFace(solidState.faceIndex, true); };
        const space = sv.createSpaceView({ stageEl, camera, renderer, solidState, textures, dives, getFilter, onChange: later, onLeave: onBeforeLift, onLand: landed });
        const warn = lg.createLeaveHint();
        const guard = lg.createLeaveGuard({ onWarn: warn, onLeave: showAll });
        // The graphics card paints the walls. When it gives up, it gets another try; without it they are seen straight on.
        let planes;
        let tries = 3;
        const painter = () => (planes === undefined ? (planes = vg.createPlanePainter({ onLost: cardLost })) : planes);
        const layers = vl.createVolumeLayers({ solidState, getFilter, onDirty: redraw, painter });
        function cardLost() { planes = --tries > 0 ? undefined : null; layers.clear(); volume.forgetCard(); redraw(); }
        const volume = vv.createVolumeView({
          stageEl, camera, renderer, solidState, dives, getFilter, spaces, onChange: later, onLeave: onBeforeLift, onLand: landed, onMove,
          layers, painter,
          onTurn: (q) => { if (parts && volume.isFree) parts.spinner.follow(q); },
          onPastEnd: (factor, isNew) => guard.push(factor, isNew),
        });
        const air = sa.createSpaceAir({ view: volume, renderer, solidState, host: spaceHost, onChange: later });
        volume.setExtra(air);
        const toggleBrush = spaceHost ? () => air.setBrush(!air.on) : null;
        const spaceControls = sc.createSpaceControls({ stageEl, view: space, renderer, solidState });
        const controls = vc.createVolumeControls({
          stageEl, view: volume, renderer, getBrush: () => (spaceHost ? air : null), onToggleBrush: toggleBrush,
          onTap: (sx, sy, e) => Boolean(tapHandler && tapHandler(sx, sy, e)),
          onHostKey: spaceHost && spaceHost.key, onMode: later, onAllShapes: showAll, onOrigin: () => volume.goOrigin(),
        });
        const hud = sh.createSpaceHud({
          resized() { space.refit(); volume.refit(); }, open: (name) => space.enter(name), overview: showAll, step: controls.step,
          enter: () => volume.land(), toggleBrush, setPlane: air.setPlane, resetDepth: air.resetDepth,
        });
        // A link opens the volume while the page is still finding its layout: the middle has to follow
        const relaid = () => { if (!volume.landing) volume.refit(); };
        window.addEventListener(LAYOUT_EVENT, relaid);
        const spinner = vs.createVolumeSpinner({
          onTurn: (axis, angle) => { if (!air.painting) volume.rotate(axis, angle); },
          onRelease: () => volume.release(),
          onFace: (face) => {
            if (!volume.isFree) volume.turnTo(face);
            else if (!air.painting) volume.show(face);
          },
          onMode: setMode,
          onReach: volume.warm,
        });
        spinner.updateContrast(darkCorner);
        const cast = renderer.setCast((tiles, redraw) => fc.createFaceCast({ solidState, dives, tiles, onChange: redraw }));
        const freeCard = () => { if (planes) planes.destroy(); planes = null; };
        parts = { relaid, createHint: lg.createLeaveHint, canFly: () => planes !== null, freeCard, space, volume, air, hud, controls, spaceControls, textures, dives, cast, spinner, guard };
        sync();
        return parts;
      });
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  const each = (fn) => { if (parts) fn(parts); };

  // Free: the walls come into sight and turn any way. Fly: the person moves through them. Face: the wall in front fills the screen.
  let flyHint = null;
  async function setMode(mode) {
    const { volume, space, createHint } = await load();
    if (space.isOn) return;
    if (mode === 'fly' && !flyHint) {
      flyHint = createHint(matchMedia('(pointer: coarse)').matches ? 'One finger looks around, two fingers move you, a pinch flies you forward and back.'
        : 'Drag to look around. W A S D or the arrow keys fly, E and Q go up and down, Shift is faster, F lands on the nearest face.');
      flyHint(true);
    }
    if (flyHint && mode !== 'fly') flyHint(false);
    if (mode !== 'face') volume.setFree(mode === 'fly'); else if (volume.isFree) volume.land(); else volume.turnTo(solidState.faceIndex); // takes back a Free picked on the way
  }
  async function showAll() {
    if (goOut()) { each((p) => p.guard.reset()); return; }
    const { volume, space, guard } = await load();
    guard.reset();
    if (volume.landing) return;
    volume.leaveNow();
    space.showAll();
  }
  const isOn = () => Boolean(parts && (parts.space.isOn || parts.volume.isOn));

  return {
    preload: () => load().catch(() => {}),
    get isLifted() { return isOn(); }, // something else than the flat canvas is on the screen
    get isDark() { return Boolean(parts && parts.space.isOn); },
    get isFocused() { return Boolean(parts && parts.volume.isFree); },
    get isPainting3D() { return Boolean(parts && parts.air.on); },
    get spaceMarks() { return parts ? parts.air.marks : null; },
    get place() { // the shape and face the person looks at, or null on the flat canvas
      if (!isOn()) return null;
      const { volume } = parts;
      return volume.isOn ? { solid: volume.focus, face: volume.face } : { solid: null, face: 0 };
    },
    showAll,
    setFree: () => setMode('free'),
    // Zooming out past the outermost layer: first a warning, the next time out to all shapes
    async pastEnd(factor, isNew) { (await load()).guard.push(factor, isNew); },
    // Out of this face and into the first one, at 0, 0, 0
    async goOrigin() {
      const { space, volume } = await load();
      if (!space.isOn) volume.goOrigin();
    },
    async lookAt(target) {
      const { space, air } = await load();
      space.leaveNow();
      air.lookAt(target);
    },
    // The open volume the way a link describes it
    async openVolume({ solid, turn, x, y, z, eye }) {
      const { space, volume } = await load();
      space.leaveNow();
      volume.openAt(solid, turn, { x, y, z, eye });
    },
    // What a link to the open volume has to say, or null
    get freePlace() { return parts && parts.volume.isFree && !parts.volume.flying ? parts.volume.place : null; },
    // Without a flight: used by links, bookmarks and "Show Me".
    async openFace(solid, face) {
      if (parts) { parts.space.leaveNow(); parts.volume.leaveNow(); }
      solidState.setSolid(solid, camera, face);
      each(sync);
      if (onLandFace) onLandFace(solidState.faceIndex, true);
    },
    marksAtScreen: (sx, sy, isTouch) => (parts ? parts.air.marksAtScreen(sx, sy, isTouch) : []),
    setPicked(ids) { each((p) => p.air.setPicked(ids)); },
    setTapHandler(fn) { tapHandler = fn; },
    refreshTools() { each(sync); },
    updateContrast(dark) { darkCorner = dark; each((p) => p.spinner.updateContrast(dark)); },
    syncRootCanvas() { each((p) => { p.dives.reload(); p.space.sheetsChanged(); p.air.reload(); sync(); }); },
    setNsfwFilterEnabled(en) { each((p) => { p.space.setNsfwFilterEnabled(en); p.volume.filterChanged(en); }); },
    setMaxTime(ts) { each((p) => { p.space.setMaxTime(ts); p.volume.filterChanged(false); }); },
    onLiveEvent(type, sid, p) { each((q) => { q.cast.onLiveEvent(type, sid, p); q.dives.onLiveEvent(type, sid, p); q.space.onLiveEvent(type, sid, p); q.volume.onLiveEvent(type, sid, p); q.air.onLiveEvent(type, sid, p); }); },
    onReconnect() { each((p) => { p.cast.reload(); p.textures.markStale(); p.dives.reload(); p.space.sheetsChanged(); p.volume.markStale(); p.air.reload(); }); },
    // Back to the flat canvas at once, before another one is opened
    dropViews() { each((p) => { p.guard.reset(); p.space.leaveNow(); p.volume.leaveNow(); }); },
    resize() { each((p) => { p.space.resize(); p.volume.resize(); }); },
    destroy() {
      each((p) => { window.removeEventListener(LAYOUT_EVENT, p.relaid); p.controls.destroy(); p.spaceControls.destroy(); p.air.destroy(); p.volume.destroy(); p.space.destroy(); p.hud.destroy(); p.spinner.destroy(); p.textures.freeAll(); p.freeCard(); });
      parts = null;
      document.body.classList.remove('in-space', 'in-volume', 'air-brush');
    },
  };
}
