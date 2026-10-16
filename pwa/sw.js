/**
 * Service worker of the pi sessions PWA.
 *
 * Two jobs and nothing else: keep the shell installed so it opens without a
 * connection, and never serve the live API from the cache. A cached session
 * list would show sessions that already closed, which is exactly the lie this
 * PWA exists to avoid.
 */
// v1 stuck early phones on the original shell (cache-first, never revalidated),
// so every shell change ships a new version and the activate handler below
// deletes the old cache. Bump this whenever the shell changes.
const VERSION = "pi-sync-v2";

const SHELL = [
  "./",
  "./index.html",
  "./group.js",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png"
];

/** Live endpoints are network-only: they answer what is open right now. */
const API_PATHS = ["/sessions", "/thread", "/send", "/publish", "/retire", "/health"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const path = new URL(event.request.url).pathname;
  if (API_PATHS.some((api) => path === api || path.endsWith(api))) return;
  event.respondWith(caches.match(event.request).then((hit) => hit ?? fetch(event.request)));
});
