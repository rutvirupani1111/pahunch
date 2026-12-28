// Keeps the app shell on the phone so it opens on a slow or lost connection. API answers are never
// stored here: needs and food change by the minute, and the app shows when it is offline instead.
// It also shows phone notifications: a push carries no message, so this asks the API for the newest
// unread inbox item and shows that, in the person's language.
const VERSION = 'pahunch-v5';
const SHELL = ['/app', '/css/app.css?v=5', '/js/i18n.js?v=3', '/js/ui.js?v=3', '/js/app.js?v=3', '/img/logo.svg', '/img/icon-192.png'];

self.window = self;
try { importScripts('/js/i18n.js?v=3'); } catch { /* notifications fall back to English below */ }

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

// ---------- notifications ----------
const LANGS = ['en', 'hi', 'gu'];
function word(key, lang) {
  const row = self.PA_I18N && self.PA_I18N[key];
  if (!row) return '';
  return row[Math.max(0, LANGS.indexOf(lang))] || row[0];
}
function noteText(item, lang) {
  const p = { ...(item.params || {}) };
  if (p.unit === 'kg') p.unit = word('kg', lang);
  else if (p.unit === 'plates') p.unit = word(String(p.qty) === '1' ? 'plate' : 'plates', lang);
  if (p.role) p.role = word('role_' + p.role, lang) || p.role;
  const s = word('n_' + item.kind, lang) || word('push_new', lang) || 'You have a new update on Pahunch.';
  return s.replace(/\{(\w+)\}/g, (m, k) => (p[k] === undefined || p[k] === null ? '' : String(p[k])));
}

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let d = null;
    try {
      const r = await fetch('/api/push/latest', { credentials: 'same-origin', headers: { 'X-Pahunch': '1' } });
      if (r.ok) d = await r.json();
    } catch { /* offline: show the plain line */ }
    const item = d && d.item;
    const lang = (d && d.lang) || 'en';
    const link = item && typeof item.link === 'string' && item.link.startsWith('#/') ? item.link : '#/inbox';
    await self.registration.showNotification('Pahunch', {
      body: item ? noteText(item, lang) : (word('push_new', lang) || 'You have a new update on Pahunch.'),
      icon: '/img/icon-192.png',
      badge: '/img/icon-192.png',
      lang: lang === 'en' ? 'en-IN' : lang,
      tag: 'pahunch',
      renotify: true,
      data: { link },
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '#/inbox';
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = open.find((c) => new URL(c.url).pathname === '/app');
    if (app) {
      await app.focus();
      app.postMessage({ go: link });
      return;
    }
    await self.clients.openWindow('/app' + link);
  })());
});
