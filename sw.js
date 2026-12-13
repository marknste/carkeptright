// Lets the app install on phones and open quickly. Always tries the network first so updates show
// right away, and falls back to the saved copy when offline. Never caches account data.
const CACHE = 'ckr-v3';
const SHELL = ['./', 'index.html', 'styles.css', 'js/app.js', 'js/core.js', 'js/car.js', 'js/records.js', 'js/family.js', 'js/scan.js', 'js/importer.js', 'js/config.js', 'js/schedule.js', 'js/pdf.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
});
