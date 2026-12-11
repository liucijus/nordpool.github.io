// Service worker: network-first for everything (prices change, deploys happen),
// falling back to the last cached copy when offline. Query strings used for
// cache-busting (?v=...) are ignored for cache keys so the cache stays small.
const CACHE = "elektra-lt-v1";
const SHELL = [
  "./", "index.html", "style.css", "app.js", "tariffs.js", "time.js",
  "config.json", "manifest.webmanifest", "icons/icon.svg", "icons/icon-192.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  const key = url.origin + url.pathname; // drop ?v=... cache busters

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) cache.put(key, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(key) || (req.mode === "navigate" && await cache.match(new URL("./", location).href));
      if (hit) return hit;
      throw err;
    }
  })());
});
