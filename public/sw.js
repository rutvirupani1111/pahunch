// Keeps the app shell on the phone so it opens on a slow or lost connection. API answers are never
// stored here: needs and food change by the minute, and the app shows when it is offline instead.
const VERSION = 'pahunch-v3';
const SHELL = ['/app', '/css/app.css?v=3', '/js/i18n.js?v=1', '/js/ui.js?v=1', '/js/app.js?v=1', '/img/logo.svg', '/img/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate' && (url.pathname === '/app' || url.pathname === '/app.html')) {
    e.respondWith(fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put('/app', copy));
      return res;
    }).catch(() => caches.match('/app')));
    return;
  }
  if (SHELL.includes(url.pathname + url.search)) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});
