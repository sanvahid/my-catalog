const CACHE_NAME = 'platgame-v1.0.14-cache';
const PUSH_API = 'https://platgame-api.san-vahid1991.workers.dev';
const IMG_CACHE = 'platgame-img-v2';
const APP_SHELL = ['./', './index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('platgame-v1.0.') && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) { const copy = response.clone(); caches.open(CACHE_NAME).then(cache => cache.put('./index.html', copy)); }
      return response;
    }).catch(() => caches.match('./index.html').then(cached => cached || caches.match('./'))));
    return;
  }
  const url = new URL(request.url);
  if (/\.(?:webp|png|jpe?g|svg|ico)$/i.test(url.pathname) && url.pathname.includes('/images/')) {
    event.respondWith(caches.open(IMG_CACHE).then(cache => cache.match(request).then(cached => {
      const net = fetch(request).then(res => { if (res.ok) cache.put(request, res.clone()); return res; }).catch(() => cached);
      return cached || net;
    })));
    return;
  }
  if (url.pathname.endsWith('/manifest.webmanifest') || /\/icons\/icon-(192|512)\.png$/.test(url.pathname)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
  }
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow('./');
  }));
});

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    let body = 'بازی جدید به کاتالوگ اضافه شد.';
    try {
      const r = await fetch(PUSH_API + '/api/push/latest', { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); if (d && d.body) body = d.body; }
    } catch (_) {}
    try { const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }); cs.forEach(c => c.postMessage({ type: 'catalog-updated' })); } catch (_) {}
    await self.registration.showNotification('بازی جدید در PlatGame', {
      body, icon: './icons/icon-192.png', badge: './icons/icon-192.png', tag: 'platgame-new-games', renotify: true
    });
  })());
});
