/* Lets the app open without a connection. Always tries the network first, so a
   new version is used as soon as it can be downloaded. It never touches review
   progress. cards.js and progress-data.js are handled in app-core.js. */
const CACHE = "road-to-poland-pages-v1";
const PAGES = ["./", "./progress.html", "./app-core.js"];
const WAIT = 4000;

self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(PAGES.map(p => new Request(p, { cache: "no-cache" })))));
});
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  const path = url.origin + url.pathname.replace(/index\.html$/, "");
  if (!PAGES.some(p => new URL(p, self.registration.scope).href === path)) return;

  const network = fetch(path, { cache: "no-cache" }).then(async r => {
    if (!r.ok) throw Error("HTTP " + r.status);
    const c = await caches.open(CACHE);
    await c.put(path, r.clone());
    return r;
  });
  e.waitUntil(network.catch(() => {}));
  e.respondWith((async () => {
    try {
      return await Promise.race([network, new Promise((_, no) => setTimeout(() => no(Error("slow")), WAIT))]);
    } catch (err) {
      return (await (await caches.open(CACHE)).match(path)) || network.catch(() => fetch(e.request));
    }
  })());
});
