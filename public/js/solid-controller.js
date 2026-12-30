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
}) {
  let view = null;
  let handle = null;
  let loadPromise = null;
  let lastDark = false;
  let lastLifted = false;

  function syncUi() {
    const lifted = Boolean(view && view.isLifted);
    if (lifted !== lastLifted) {
      lastLifted = lifted;
      if (typeof document !== 'undefined') document.body.classList.toggle('solid-lifted', lifted);
      if (onLiftedChange) onLiftedChange(lifted);
    }
    if (handle) {
      if (solidState.solid === 'flat') handle.setVisible(false);
      else handle.draw();
    }
  }

  async function ensureLoaded() {
    if (view && handle) return;
    if (!loadPromise) {
      loadPromise = Promise.all([import('./solid-view.js'), import('./solid-handle.js')]).then(([vm, hm]) => {
        view = vm.createSolidView({
          stageEl,
          camera,
          renderer,
          solidState,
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
    get isLifted() { return Boolean(view && view.isLifted); },
    getShareFace() { return view ? view.getShareFace() : solidState.getShareFace(); },
    async selectSolid(nextSolid, targetFace = 0) {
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
      if (onBeforeLift) onBeforeLift();
      await ensureLoaded();
      if (view) view.snapToFace(faceIdx);
    },
    async toggleLiftOrLand() {
      if (solidState.solid === 'flat') return false;
      if (!this.isLifted && onBeforeLift) onBeforeLift();
      await ensureLoaded();
      return view ? view.toggleLiftOrLand() : false;
    },
    syncRootCanvas() {
      if (view) view.syncSolid();
      syncUi();
    },
    setNsfwFilterEnabled(enabled) {
      if (view) view.setNsfwFilterEnabled(enabled);
    },
    setMaxTime(tsMs) {
      if (view) view.setMaxTime(tsMs);
    },
    onLiveEvent(type, sheetId, payload) {
      if (view) view.onLiveEvent(type, sheetId, payload);
    },
    updateContrast(isDark) {
      lastDark = Boolean(isDark);
      if (handle) handle.updateContrast(lastDark);
    },
    destroy() {
      if (handle) handle.destroy();
      if (view) view.destroy();
      if (typeof document !== 'undefined') document.body.classList.remove('solid-lifted');
    },
  };
}
