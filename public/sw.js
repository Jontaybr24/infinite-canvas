// Installable web app service worker: caches static public shell, network-first for live pages & API.

const CACHE_NAME = 'ic-shell-v2.2.0';
const SHELL_ASSETS = [
  '/',
  '/css/style.css',
  '/favicon.svg',
  '/logo.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isCacheableStatic(pathname) {
  return pathname.startsWith('/css/')
    || pathname.startsWith('/js/')
    || pathname.startsWith('/shared/')
    || pathname.startsWith('/icons/')
    || pathname === '/favicon.svg'
    || pathname === '/logo.svg'
    || pathname === '/manifest.webmanifest';
}

// A report is waiting. Only moderators who asked for it get these, and what arrives is { reports, url }.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data.json(); } catch { /* say it without the number */ }
  const n = Number(data.reports) || 0;
  event.waitUntil(Promise.all([
    self.registration.showNotification('Infinite Canvas', {
      body: n > 1 ? `${n} reports are waiting.` : 'A report is waiting.',
      icon: '/icons/icon-192.png',
      tag: 'reports', // one notification that changes, not one for each
      renotify: true,
      data: { url: typeof data.url === 'string' ? data.url : '/' },
    }),
    n > 0 && self.navigator.setAppBadge ? self.navigator.setAppBadge(n).catch(() => {}) : null,
  ]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin);
  if (url.origin === self.location.origin) event.waitUntil(self.clients.openWindow(url.href));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/')),
    );
    return;
  }

  if (isCacheableStatic(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req)),
    );
  }
});
