const CACHE_NAME = "order-ocr-pwa-v11";
const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=11",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./js/config.js?v=11",
  "./js/calculator.js?v=11",
  "./js/geometry.js?v=11",
  "./js/motion.js?v=11",
  "./js/camera.js?v=11",
  "./js/ocr-gemini.js?v=11",
  "./js/ocr-local.js?v=11",
  "./js/overlay.js?v=11",
  "./js/qrcode.js?v=11",
  "./js/app.js?v=11",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        APP_SHELL_ASSETS.map(async (url) => {
          try {
            const res = await fetch(new Request(url, { cache: "reload" }));
            if (res && res.ok) {
              await cache.put(url, res);
            }
          } catch {
            // Ignore transient offline error during install
          }
        })
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Never intercept or cache cross-origin API calls (e.g., Gemini API, Tesseract CDN)
  if (url.origin !== self.location.origin) return;

  // Network-first with HTTP cache revalidation so GitHub Pages updates propagate immediately
  event.respondWith(
    fetch(request, { cache: "no-cache" })
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request, { ignoreSearch: true }))
  );
});
