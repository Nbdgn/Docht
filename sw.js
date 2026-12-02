// Offline-Speicher für die Web-App. App-Dateien: sofort aus dem Speicher, im Hintergrund aktualisieren.
// Kurse (Hyperliquid) und Nachrichten immer frisch aus dem Netz.
const VERSION = 'docht-__BUILD__';
const SHELL = ['app.html', 'styles.css', 'manifest.webmanifest', 'src/main.js', 'src/chat.js', 'src/chart.js', 'src/patterns.js',
  'src/library.js', 'src/match.js', 'src/outcome.js', 'src/history.js', 'src/rules.js', 'src/nlu.js', 'src/funding.js', 'src/data.js',
  'src/store.js', 'src/worker.js', 'src/constants.js', 'src/moves.js', 'src/explain.js', 'src/news.js', 'src/why.js', 'src/markets.js', 'src/fx.js',
  'data/dataset.js', 'data/funding.js', 'data/curated.js', 'icons/logo.svg', 'icons/icon-180.png', 'icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Hyperliquid u. a. nie zwischenspeichern
  if (url.pathname.includes('/news/')) return;                              // Nachrichten immer frisch
  e.respondWith(caches.open(VERSION).then(async (c) => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
