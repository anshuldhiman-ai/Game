// Cache-First for heavy static 3D assets (.glb, .webp, .wasm, audio) for
// instant 2-3s page refreshes; Network-First for app shell (HTML/JS/CSS) so
// deployments never serve stale code.
const ASSET_CACHE = 'mini-india-sw-v1';
const HEAVY_ASSET_RE = /\.(glb|gltf|webp|wasm|wav|mp3|ogg)(\?|$)/i;

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  if (HEAVY_ASSET_RE.test(req.url)) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok) {
          void cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      }),
    );
    return;
  }

  event.respondWith(fetch(req));
});
