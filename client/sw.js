// Service worker: keeps the app shell (built files) in a cache so the app opens offline.
// Notes themselves live in IndexedDB, not here. The build fills in FILES and VERSION. A file not in
// FILES (the maths solver's chunk) is fetched from the network as usual, and fails offline.
const FILES = __FILES__;
const CACHE = 'just-write-' + __VERSION__;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('just-write-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.includes('/api/')) return;
  // pages always get the cached shell; the hash part (#key=, #note=) is not sent anyway
  const key = req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req;
  e.respondWith(caches.match(key, { ignoreSearch: req.mode === 'navigate' }).then(hit => hit || fetch(req)));
});
