// Lightweight browser Safe Mode preference storage and toggle binding (no detector payload).

export const NSFW_STORAGE_KEY = 'ic_nsfw_filter';

export function loadNsfwFilterPref(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return true;
    if (storage.getItem('ic_age_verified') === 'under18') return true;
    const raw = storage.getItem(NSFW_STORAGE_KEY);
    if (raw === 'off' || raw === 'false' || raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveNsfwFilterPref(enabled, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    if (!storage) return;
    storage.setItem(NSFW_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function bindNsfwToggle(btnEl, onChange, opts = {}) {
  let enabled = loadNsfwFilterPref();

  function syncUi() {
    if (!btnEl) return;
    btnEl.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btnEl.classList.toggle('active', enabled);
    const labelEl = btnEl.querySelector('.nav-toggle-label');
    const text = enabled ? 'Safe: On' : 'Safe: Off';
    if (labelEl) labelEl.textContent = text;
    else btnEl.textContent = text;
    btnEl.title = enabled
      ? 'Safe mode is on (click to turn off)'
      : 'Safe mode is off (click to turn on)';
  }

  function setEnabled(next, persist = true) {
    const val = Boolean(next);
    if (val === enabled) {
      syncUi();
      return;
    }
    enabled = val;
    if (persist) saveNsfwFilterPref(enabled);
    syncUi();
    if (onChange) onChange(enabled);
  }

  function handleClick() {
    if (enabled && opts.beforeDisable) {
      const ok = opts.beforeDisable(() => setEnabled(false, true));
      if (!ok) {
        if (btnEl && typeof btnEl.blur === 'function') btnEl.blur();
        return;
      }
    }
    setEnabled(!enabled, true);
    if (btnEl && typeof btnEl.blur === 'function') btnEl.blur();
  }

  function handleStorage(e) {
    if (e.key === NSFW_STORAGE_KEY) {
      setEnabled(loadNsfwFilterPref(), false);
    }
  }

  syncUi();
  if (btnEl) btnEl.addEventListener('click', handleClick);
  if (typeof window !== 'undefined') window.addEventListener('storage', handleStorage);

  return {
    isEnabled: () => enabled,
    setEnabled,
    destroy() {
      if (btnEl) btnEl.removeEventListener('click', handleClick);
      if (typeof window !== 'undefined') window.removeEventListener('storage', handleStorage);
    },
  };
}
