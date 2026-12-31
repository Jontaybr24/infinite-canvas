// Lazy loader & coordinator uniting solid-state, solid-view, and solid-handle across live, gallery, and moderation views.
// Zero turning/texture scripts are loaded until a non-flat solid is chosen.

export function createSolidController({
  stageEl,
  handleParent = document.body,
  camera,
  renderer,
  solidState,
  onBeforeLift,
  onLiftedChange,
  onLandFace,
  spaceHost = null, // tools for the 3D brush; views without it can only look
}) {
  let view = null;
  let handle = null;
  let roamView = null;
  let sharedTextures = null;
  let loadPromise = null;
  let roamPromise = null;
  let texPromise = null;
  let lastDark = false;
  let lastLifted = false;

  function ensureSharedTextures() {
    if (sharedTextures) return Promise.resolve(sharedTextures);
    if (!texPromise) {
      texPromise = import('./face-textures.js').then(({ createFaceTextures }) => {
        sharedTextures = createFaceTextures({
          onDirty: () => {
            if ((view && view.isLifted) || (roamView && roamView.isActive)) renderer.scheduleDraw();
          },
          getNsfwEnabled: () => renderer.isNsfwFilterEnabled(),
          getMaxTime: () => renderer.getMaxTime(),
        });
        return sharedTextures;
      });
    }
    return texPromise;
  }

  function syncUi() {
    const lifted = Boolean((view && view.isLifted) || (roamView && roamView.isActive));
    if (lifted !== lastLifted) {
      lastLifted = lifted;
      if (typeof document !== 'undefined') document.body.classList.toggle('solid-lifted', lifted);
      if (onLiftedChange) onLiftedChange(lifted);
    }
    if (handle) {
      if (solidState.solid === 'flat' || (roamView && roamView.isActive)) handle.setVisible(false);
      else handle.draw();
    }
  }

  async function ensureRoamLoaded() {
    if (roamView) return roamView;
    if (!roamPromise) {
      roamPromise = import('./free-roam-3d.js').then(({ createFreeRoamView }) => {
        roamView = createFreeRoamView({
          stageEl,
          camera,
          renderer,
          solidState,
          host: spaceHost,
          onExit() {
            syncUi();
          },
          onLandAt({ faceIndex, x, y, z }) {
            if (solidState.solid !== 'flat' && faceIndex !== solidState.faceIndex) {
              solidState.setFace(faceIndex, camera);
            }
            camera.setView(x, y, z);
            solidState.saveCamera(camera);
            if (onLandFace) onLandFace(solidState.faceIndex, true);
            syncUi();
          },
        });
        return roamView;
      });
    }
    return roamPromise;
  }

  async function ensureLoaded() {
    if (view && handle) return;
    if (!loadPromise) {
      loadPromise = Promise.all([import('./solid-view.js'), import('./solid-handle.js'), ensureSharedTextures()]).then(([vm, hm, tex]) => {
        view = vm.createSolidView({
          stageEl,
          camera,
          renderer,
          solidState,
          sharedTextures: tex,
          onStateChange: syncUi,
          onLandFace(faceIdx, announce) {
            if (onLandFace) onLandFace(faceIdx, announce);
            syncUi();
          },
        });
        handle = hm.createSolidHandle(handleParent, {
          getState: () => view.getHandleState(),
          onBeginDrag() { if (onBeforeLift) onBeforeLift(); },
          onApplyDeltaQ(dq, liftNow) { view.applyDeltaQ(dq, liftNow); },
          onEndDrag() { view.releaseDrag(); },
          onClickFace(f) {
            if (onBeforeLift) onBeforeLift();
            view.snapToFace(f);
          },
          onToggleLift() {
            if (!view.isLifted && onBeforeLift) onBeforeLift();
            view.toggleLiftOrLand();
          },
        });
        handle.updateContrast(lastDark);
        view.syncSolid();
        syncUi();
      });
    }
    await loadPromise;
  }

  if (solidState.solid !== 'flat') ensureLoaded();

  return {
    get isLifted() { return Boolean((view && view.isLifted) || (roamView && roamView.isActive)); },
    get isFreeRoam() { return Boolean(roamView && roamView.isActive); },
    getShareFace() { return view ? view.getShareFace() : solidState.getShareFace(); },
    async selectSolid(nextSolid, targetFace = 0) {
      if (roamView && roamView.isActive) roamView.exit();
      const wasLifted = Boolean(view && view.isLifted);
      if (wasLifted && view) view.syncSolid();
      solidState.setSolid(nextSolid, camera, targetFace);
      if (nextSolid !== 'flat') {
        await ensureLoaded();
        if (view) view.syncSolid();
      } else if (view) {
        view.syncSolid();
      }
      if (onLandFace) onLandFace(solidState.faceIndex, true);
      syncUi();
    },
    async snapToFace(faceIdx) {
      if (solidState.solid === 'flat') return;
      if (roamView && roamView.isActive) roamView.exit();
      if (onBeforeLift) onBeforeLift();
      await ensureLoaded();
      if (view) view.snapToFace(faceIdx);
    },
    async toggleLiftOrLand() {
      if (solidState.solid === 'flat') return false;
      if (roamView && roamView.isActive) roamView.exit();
      if (!this.isLifted && onBeforeLift) onBeforeLift();
      await ensureLoaded();
      return view ? view.toggleLiftOrLand() : false;
    },
    async toggleFreeRoam() {
      if (view && view.isLifted) view.syncSolid();
      if (!this.isFreeRoam && onBeforeLift) onBeforeLift();
      const rv = await ensureRoamLoaded();
      const on = rv.toggle();
      syncUi();
      return on;
    },
    // 3D brush
    get isPainting3D() { return Boolean(roamView && roamView.brushOn); },
    get spaceMarks() { return roamView ? roamView.marks : null; },
    get freeRoam() { return roamView; },
    async lookAt(target) {
      const next = target.solid || 'flat';
      if (solidState.solid !== next) await this.selectSolid(next, 0);
      if (view && view.isLifted) view.syncSolid();
      if (!this.isFreeRoam && onBeforeLift) onBeforeLift();
      const rv = await ensureRoamLoaded();
      rv.lookAt(target);
      syncUi();
    },
    syncRootCanvas() {
      if (view) view.syncSolid();
      if (roamView) roamView.syncSolid();
      syncUi();
    },
    setNsfwFilterEnabled(enabled) {
      if (view) view.setNsfwFilterEnabled(enabled);
      if (roamView) roamView.setNsfwFilterEnabled(enabled);
    },
    setMaxTime(tsMs) {
      if (view) view.setMaxTime(tsMs);
      if (roamView) roamView.setMaxTime(tsMs);
    },
    onLiveEvent(type, sheetId, payload) {
      if (view) view.onLiveEvent(type, sheetId, payload);
      if (roamView) roamView.onLiveEvent(type, sheetId, payload);
    },
    onReconnect() {
      if (sharedTextures) sharedTextures.markStale();
      if (roamView) roamView.syncSolid();
    },
    updateContrast(isDark) {
      lastDark = Boolean(isDark);
      if (handle) handle.updateContrast(lastDark);
    },
    destroy() {
      if (roamView) roamView.destroy();
      if (handle) handle.destroy();
      if (view) view.destroy();
      if (sharedTextures) { sharedTextures.freeAll(); sharedTextures = null; }
      if (typeof document !== 'undefined') {
        document.body.classList.remove('solid-lifted');
        document.body.classList.remove('free-roam-active');
      }
    },
  };
}
