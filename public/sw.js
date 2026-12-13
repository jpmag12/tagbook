// Tagbook service worker: lets the app open with no internet connection.
//
// How updates reach the phone:
//   - Pages and code are fetched from the network first whenever there is a
//     connection, so a new deploy shows up the next time the app is opened.
//   - The saved copy is only used when the phone is offline.
//   - Bump CACHE_VERSION when files are added or renamed so old copies are cleared.
//
// This file never touches the person's data. Items, sales and photos live in
// localStorage and IndexedDB, which the service worker does not read or change.

const CACHE_VERSION = 'tagbook-v1';
const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then(cache => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then(res => {
        // Keep the saved copy fresh with whatever the network returned.
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_VERSION).then(cache => cache.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: true })
          .then(hit => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined))
          .then(hit => hit || new Response('Offline and this file is not saved yet.', { status: 503 }))
      )
  );
});
