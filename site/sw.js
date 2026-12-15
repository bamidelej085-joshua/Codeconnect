/* CodeConnect service worker.
   - the app shell (the page) is kept for offline start: the newest page is used whenever the network works
   - the editor files (/vendor) are kept after the first visit, so the editor opens instantly
   - API calls and account data are never cached
   - tapping a notification opens or focuses the app */
const VENDOR = 'cc-vendor-2';
const SHELL = 'cc-shell-3';
self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png']).catch(() => {})));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VENDOR && key !== SHELL) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(SHELL)).put('/', res.clone());
        return res;
      } catch {
        return (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }
  if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/icons/') || url.pathname === '/manifest.webmanifest') {
    const cache = url.pathname.startsWith('/vendor/') ? VENDOR : SHELL;
    e.respondWith((async () => {
      const c = await caches.open(cache);
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    })());
  }
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (list.length) return list[0].focus();
    return self.clients.openWindow('/');
  })());
});
