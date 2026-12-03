// RattleChat service worker: caches the whole app so it opens and works offline.
// Bump VERSION whenever any file below changes (tools/build-web.sh does it for you).
const VERSION = 'rattlechat-4d4f3f72f5fd';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'audio-worklet.js', 'modem-worker.js', 'modem-core.js',
  'wasm/rattlechat.js', 'wasm/rattlechat.wasm', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
  'fonts/fonts.css', 'fonts/Saira-latin.woff2', 'fonts/Saira-latin-ext.woff2', 'fonts/Inter-latin.woff2', 'fonts/Inter-latin-ext.woff2',
  'fonts/JetBrainsMono-latin.woff2', 'fonts/JetBrainsMono-latin-ext.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('rattlechat-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// cache first (works offline); anything not in the cache goes to the network
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request)));
});
