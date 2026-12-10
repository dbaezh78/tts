// ============================================================================
// NOIZ AI STUDIO V3 PRO — SERVICE WORKER (v3.5)
// Network-first strategy for app shell so GitHub Pages & IIS serve v3.5 immediately
// Automatically purges older cache buckets on activation.
// ============================================================================

const SW_CACHE_VERSION = "noiz-studio-shell-v3.8";
const PRESERVED_CACHES = new Set([SW_CACHE_VERSION, "noiz-piper-onnx-cache-v1"]);

self.addEventListener("install", event => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys =>
        Promise.all(
          keys
            .filter(key => !PRESERVED_CACHES.has(key))
            .map(oldKey => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // Never intercept cross-origin API calls, HuggingFace Spaces, Firebase, or audio streams
  if (url.origin !== self.location.origin) return;

  // Network-first for all local app assets (HTML, JS, CSS, JSON) so updates appear immediately
  event.respondWith(
    fetch(req)
      .then(networkRes => {
        if (networkRes && networkRes.ok && networkRes.type === "basic") {
          const clone = networkRes.clone();
          caches.open(SW_CACHE_VERSION).then(cache => cache.put(req, clone)).catch(() => {});
        }
        return networkRes;
      })
      .catch(() => caches.match(req))
  );
});
