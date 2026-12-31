// Loads the space view the first time it is needed and passes messages between it and the page.
// Until then a page only pays for the flat canvas.

export function createSolidController({
  stageEl,
  camera,
  renderer,
  solidState,
  onBeforeLift,
  onLiftedChange,
  onLandFace,
  onSync,
  spaceHost = null, // tools for the 3D brush; pages without it can only look
}) {
  let parts = null; // { view, air, hud, controls, textures }
  let loading = null;
  let lifted = false;
  let lastSpot = '';
  let tapHandler = null;
  let darkCorner = false;
  let nextFace = null;

  function sync() {
    const { view, air, hud, spinner } = parts;
    air.sync();
    hud.sync({
      on: view.isOn && !view.landing, focus: view.focus, last: solidState.solid, face: view.focus ? view.faceOf(view.focus) : 0,
      painting: air.on, plane: air.plane, depthText: `Depth ${Math.round(air.depth * 100)}`,
    });
    const { focus, turning } = view;
    if (solidState.rootId == null || (view.isOn && !focus)) spinner.sync(null);
    else if (!view.isOn || turning) spinner.sync({ solid: solidState.solid, face: solidState.faceIndex, free: false, live: null });
    else spinner.sync({ solid: focus, face: view.faceOf(focus), free: !view.landing, live: view.turnOf(focus) });
    const up = view.isOn && !turning; // a turn from face to face leaves the drawing tools where they are
    if (lifted !== up) {
      lifted = up;
      document.body.classList.toggle('in-space', lifted);
      if (onLiftedChange) onLiftedChange(lifted);
    }
    document.body.classList.toggle('air-brush', air.on);
    const spot = `${view.isOn}|${view.focus}|${view.focus && view.faceOf(view.focus)}`;
    if (spot !== lastSpot) { lastSpot = spot; if (onSync) onSync(); }
  }

  function load() {
    if (!loading) {
      loading = Promise.all([
        import('./face-textures.js'), import('./space-view.js'), import('./space-air.js'), import('./space-hud.js'), import('./space-controls.js'),
        import('./face-cast.js'), import('./volume-spinner.js'),
      ]).then(([ft, sv, sa, sh, sc, fc, vs]) => {
        const textures = ft.createFaceTextures({
          onDirty: () => { if (parts && parts.view.isOn) renderer.scheduleDraw(); },
          getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
          getMaxTime: () => renderer.getMaxTime(),
        });
        let queued = false;
        const later = () => { // many small changes in one frame are one update of the bar
          if (queued || !parts) return;
          queued = true;
          queueMicrotask(() => { queued = false; if (parts) sync(); });
        };
        const view = sv.createSpaceView({
          stageEl, camera, renderer, solidState, textures, onChange: later, onLeave: onBeforeLift,
          onLand() {
            if (onLandFace) onLandFace(solidState.faceIndex, true);
            const next = nextFace;
            nextFace = null;
            if (next != null) queueMicrotask(() => { if (parts && !view.isOn) view.turnTo(next); });
          },
          onTurn: (q) => { if (parts) parts.spinner.follow(q); },
        });
        const air = sa.createSpaceAir({ view, renderer, solidState, host: spaceHost, onChange: later });
        view.setExtra(air);
        const toggleBrush = spaceHost ? () => air.setBrush(!air.on) : null;
        const controls = sc.createSpaceControls({
          stageEl, view, renderer, solidState, getBrush: () => (spaceHost ? air : null), onToggleBrush: toggleBrush,
          onTap: (sx, sy, e) => Boolean(tapHandler && view.focus && tapHandler(sx, sy, e)),
          onHostKey: spaceHost && spaceHost.key, onMode: later,
        });
        const hud = sh.createSpaceHud({
          resized: view.refit, open: (name) => view.enter(name), overview: view.showAll, step: controls.step,
          enter: () => view.enter(view.focus), toggleBrush, setPlane: air.setPlane, resetDepth: air.resetDepth,
        });
        const spinner = vs.createVolumeSpinner({
          onTurn: (axis, angle) => { if (view.focus) view.rotate(view.focus, axis, angle); },
          onRelease: () => { if (view.focus) view.release(view.focus); },
          onFace: (face) => {
            if (view.turning) nextFace = face; // picked while the last turn is still running
            else if (!view.isOn) view.turnTo(face);
            else if (view.focus && !view.landing) view.snapTo(view.focus, face);
          },
          onFree: setFree,
        });
        spinner.updateContrast(darkCorner);
        const cast = renderer.setCast((tiles, redraw) => fc.createFaceCast({ solidState, dives: view.dives, tiles, onChange: redraw }));
        parts = { view, air, hud, controls, textures, cast, spinner };
        sync();
        return parts;
      });
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  const each = (fn) => { if (parts) fn(parts); };

  // Free: the shape floats in front and turns any way. Face: its nearest face becomes the canvas.
  async function setFree(on) {
    const { view } = await load();
    if (on) view.focusOn(view.focus || solidState.solid); else if (view.focus) view.enter(view.focus);
  }

  return {
    preload: () => load().catch(() => {}),
    get isLifted() { return Boolean(parts && parts.view.isOn); },
    get isFocused() { return Boolean(parts && parts.view.isOn && parts.view.focus); },
    get isPainting3D() { return Boolean(parts && parts.air.on); },
    get spaceMarks() { return parts ? parts.air.marks : null; },
    get place() { // the shape and face the person looks at, or null on the flat canvas
      if (!parts || !parts.view.isOn) return null;
      const solid = parts.view.focus;
      return { solid, face: solid ? parts.view.faceOf(solid) : 0 };
    },
    async showAll() { (await load()).view.showAll(); },
    setFree,
    async lookAt(target) { (await load()).air.lookAt(target); },
    // Without a flight: used by links, bookmarks and "Show Me".
    async openFace(solid, face) {
      if (parts && parts.view.isOn) parts.view.leaveNow();
      solidState.setSolid(solid, camera, face);
      each(sync);
      if (onLandFace) onLandFace(solidState.faceIndex, true);
    },
    marksAtScreen: (sx, sy, isTouch) => (parts ? parts.air.marksAtScreen(sx, sy, isTouch) : []),
    setPicked(ids) { each((p) => p.air.setPicked(ids)); },
    setTapHandler(fn) { tapHandler = fn; },
    refreshTools() { each(sync); },
    updateContrast(dark) { darkCorner = dark; each((p) => p.spinner.updateContrast(dark)); },
    syncRootCanvas() { each((p) => { p.view.sheetsChanged(); p.air.reload(); sync(); }); },
    setNsfwFilterEnabled(en) { each((p) => p.view.setNsfwFilterEnabled(en)); },
    setMaxTime(ts) { each((p) => p.view.setMaxTime(ts)); },
    onLiveEvent(type, sid, p) { each((q) => { q.cast.onLiveEvent(type, sid, p); q.view.onLiveEvent(type, sid, p); q.air.onLiveEvent(type, sid, p); }); },
    onReconnect() { each((p) => { p.cast.reload(); p.textures.markStale(); p.view.sheetsChanged(); p.air.reload(); }); },
    resize() { each((p) => p.view.resize()); },
    destroy() {
      each((p) => { p.controls.destroy(); p.air.destroy(); p.view.destroy(); p.hud.destroy(); p.spinner.destroy(); p.textures.freeAll(); });
      parts = null;
      document.body.classList.remove('in-space', 'air-brush');
    },
  };
}
