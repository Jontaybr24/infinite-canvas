// PWA registration and install prompt helper.

export function initPwa(installBtnEl = null) {
  if (typeof window === 'undefined') return;
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }

  let deferredPrompt = null;
  function syncBtn() {
    if (!installBtnEl) return;
    installBtnEl.classList.toggle('hidden', !deferredPrompt);
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    syncBtn();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    syncBtn();
  });

  if (installBtnEl) {
    installBtnEl.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch { /* ignore */ }
      deferredPrompt = null;
      syncBtn();
    });
  }
}
