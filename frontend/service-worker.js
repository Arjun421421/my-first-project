const CACHE_NAME = 'hallconnect-shell-v15';
const SHELL_FILES = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/frontend/home.js',
  '/assets/vemana_logo.jpeg',
  '/assets/app-icon-192.png',
  '/assets/app-icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('hallconnect-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' ||
      url.origin !== self.location.origin ||
      url.pathname === '/api' ||
      url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(request, {
      cache: request.mode === 'navigate' ||
        url.pathname === '/frontend/home.js' ||
        url.pathname === '/service-worker.js'
        ? 'no-cache'
        : 'default'
    })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return caches.match('/index.html');
        }
        return Response.error();
      })
  );
});
