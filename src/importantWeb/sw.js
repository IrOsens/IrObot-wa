'use strict';
// Service worker for the home-screen app. Pages and assets are fetched from the network first so
// an update is live on the next open; the cached copy is only used when the server cannot be reached.
// /api/ is never cached: chat data stays on the server.
const CACHE = 'irobot-shell-v5';
const SHELL = [
  '/', '/status', '/saved', '/stickers', '/style.css', '/stickers.css', '/ui.js', '/sticker-ui.js',
  '/app.js', '/status.js', '/saved.js', '/stickers.js', '/pwa.js', '/icon.svg', '/icon-192.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(event.request)
    .then((response) => {
      if (response.ok && SHELL.includes(url.pathname)) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    })
    .catch(() => caches.match(event.request, { ignoreSearch: true })
      .then((cached) => cached || new Response('Server bot tidak terjangkau.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))));
});

// A message notification (shown by app.js): focus an open Web UI and open that chat there, or
// open a new window on it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { w, chat } = event.notification.data || {};
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const client = list.find((item) => new URL(item.url).pathname === '/') || list[0];
    if (client) {
      client.postMessage({ type: 'open-chat', w, chat });
      return client.focus();
    }
    return self.clients.openWindow(w && chat ? `/?w=${encodeURIComponent(w)}&chat=${encodeURIComponent(chat)}` : '/');
  }));
});
