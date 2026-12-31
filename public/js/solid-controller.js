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

  function sync() {
    const { view, air, hud } = parts;
    air.sync();
    hud.sync({
      on: view.isOn && !view.landing, focus: view.focus, last: solidState.solid, face: view.focus ? view.faceOf(view.focus) : 0,
      locked: view.locked, painting: air.on, plane: air.plane, turning: Boolean(spaceHost && spaceHost.tool() === 'hand'),
      depthText: `Depth ${Math.round(air.depth * 100)}`,
    });
    if (lifted !== view.isOn) {
      lifted = view.isOn;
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
        import('./face-cast.js'),
      ]).then(([ft, sv, sa, sh, sc, fc]) => {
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
          onLand() { if (onLandFace) onLandFace(solidState.faceIndex, true); },
        });
        const air = sa.createSpaceAir({ view, renderer, solidState, host: spaceHost, onChange: later });
        view.setExtra(air);
        const toggleBrush = spaceHost ? () => air.setBrush(!air.on) : null;
        const controls = sc.createSpaceControls({
          stageEl, view, renderer, solidState, getBrush: () => (spaceHost ? air : null), onToggleBrush: toggleBrush,
          onTap: (sx, sy, e) => Boolean(tapHandler && view.focus && tapHandler(sx, sy, e)),
          onUndo: spaceHost && spaceHost.undo, onHostKey: spaceHost && spaceHost.key, onMode: later,
        });
        const hud = sh.createSpaceHud({
          resized: view.refit, open: (name) => view.enter(name), overview: view.showAll, step: controls.step,
          enter: () => view.enter(view.focus), toggleLock: () => view.setLocked(!view.locked), toggleBrush,
          setPlane: air.setPlane, resetDepth: air.resetDepth, toggleTurn: () => { spaceHost.key('h'); later(); },
        });
        const cast = renderer.setCast((tiles, redraw) => fc.createFaceCast({ solidState, dives: view.dives, tiles, onChange: redraw }));
        parts = { view, air, hud, controls, textures, cast };
        return parts;
      });
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  const each = (fn) => { if (parts) fn(parts); };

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
    async spin() {
      const { view } = await load();
      if (view.isOn && view.focus) view.goBack(); else view.focusOn(solidState.solid);
    },
    async lookAt(target) { (await load()).air.lookAt(target); },
    // Without a flight: used by links, bookmarks and "Show Me".
    async openFace(solid, face) {
      if (parts && parts.view.isOn) parts.view.leaveNow();
      solidState.setSolid(solid, camera, face);
      if (onLandFace) onLandFace(solidState.faceIndex, true);
    },
    marksAtScreen: (sx, sy, isTouch) => (parts ? parts.air.marksAtScreen(sx, sy, isTouch) : []),
    setPicked(ids) { each((p) => p.air.setPicked(ids)); },
    setTapHandler(fn) { tapHandler = fn; },
    refreshTools() { each(sync); },
    syncRootCanvas() { each((p) => { p.view.sheetsChanged(); p.air.reload(); sync(); }); },
    setNsfwFilterEnabled(en) { each((p) => p.view.setNsfwFilterEnabled(en)); },
    setMaxTime(ts) { each((p) => p.view.setMaxTime(ts)); },
    onLiveEvent(type, sid, p) { each((q) => { q.cast.onLiveEvent(type, sid, p); q.view.onLiveEvent(type, sid, p); q.air.onLiveEvent(type, sid, p); }); },
    onReconnect() { each((p) => { p.cast.reload(); p.textures.markStale(); p.view.sheetsChanged(); p.air.reload(); }); },
    resize() { each((p) => p.view.resize()); },
    destroy() {
      each((p) => { p.controls.destroy(); p.air.destroy(); p.view.destroy(); p.hud.destroy(); p.textures.freeAll(); });
      parts = null;
      document.body.classList.remove('in-space', 'air-brush');
    },
  };
}
