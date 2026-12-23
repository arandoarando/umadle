// Umadle's service worker (registered by index.html). It's what lets browsers install the site as
// an app, and with no connection it shows offline.html instead of the browser's error page.
// Everything else goes to the network as it always did: .htaccess's cache rules and build.mjs's
// ?v= stamps still decide what's fresh, and nothing big (models, songs) is cached here.
const VERSION = "e46b5b80"; // offline.html's hash, stamped by build.mjs, so a new offline page reinstalls this
const CACHE = `umadle-offline-${VERSION}`;
const OFFLINE = new URL("offline.html", self.registration.scope).href;
const KEEP = [OFFLINE, new URL("icons/app-192.png", self.registration.scope).href];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(KEEP.map(url => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("umadle-") && key !== CACHE) await caches.delete(key);
    await self.registration.navigationPreload?.enable(); // the page's request starts while this wakes up
    await self.clients.claim();
  })());
});

// Pages: the network, as before; only when that fails, the offline page (and its icon). Other
// requests aren't touched.
self.addEventListener("fetch", e => {
  if (e.request.mode !== "navigate") {
    if (e.request.url === KEEP[1]) e.respondWith(fetch(e.request).catch(() => caches.match(KEEP[1]).then(r => r ?? Response.error())));
    return;
  }
  e.respondWith((async () => {
    try {
      // A failed navigation-preload request says nothing about the network — the spec
      // rejects preloadResponse when the preload fails — so don't treat it as offline:
      // fall through to the real request instead.
      return (await e.preloadResponse?.catch(() => null)) ?? await fetch(e.request);
    } catch {
      return (await caches.match(OFFLINE)) ?? Response.error();
    }
  })());
});

// Tapping a daily streak reminder notification focuses an open Umadle tab or opens a new one.
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) if (c.url.startsWith(self.registration.scope) && "focus" in c) return c.focus();
    return self.clients.openWindow?.(self.registration.scope);
  }));
});
