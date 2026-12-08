/* GIZER NBA service worker (Project Pocket, D-047).
 *
 * What it does: keeps the app's own versioned script, style and font files, and shows an offline page when a
 * page cannot be loaded. That is all.
 *
 * What it must never do: store or replay anything under /api/. Research records, scores, prices and the session are
 * always fetched from the server, so nothing shown as current can come from a cache. A request this file does not
 * answer goes to the network exactly as if no service worker existed.
 */
const VERSION = "v1";
const SHELL = `gizer-shell-${VERSION}`;
const STATIC = `gizer-static-${VERSION}`;
const OFFLINE_URL = "/offline.html";
const PRECACHE = [OFFLINE_URL, "/icons/icon-192.png"];
const STATIC_LIMIT = 160;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("gizer-") && k !== SHELL && k !== STATIC).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length <= STATIC_LIMIT) return;
  await Promise.all(keys.slice(0, keys.length - STATIC_LIMIT).map((k) => cache.delete(k)));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Data, the session and the build marker always come from the network.
  if (url.pathname.startsWith("/api/") || url.pathname === "/build-id.txt") return;

  // Build output: file names carry a content hash, so a stored copy is the same file.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.open(STATIC).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) {
          cache.put(req, res.clone()).then(() => trim(cache)).catch(() => {});
        }
        return res;
      }),
    );
    return;
  }

  // Pages: always the network. Only when there is no connection at all, the offline page.
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(() => caches.match(OFFLINE_URL).then((r) => r ?? Response.error())));
  }
});
