/* Notifikátor videohry.tv – service worker
 * VERZIA musí byť rovnaká ako v app.js. Zmena tohto súboru = telefón stiahne novú verziu
 * a aplikácia (aj ikonka na ploche) sa sama obnoví.
 */
const VERZIA = "0.11";
const CACHE = "notifikator-" + VERZIA;
const SUBORY = [
  "./", "index.html", "styles.css", "app.js", "config.js", "manifest.webmanifest",
  "icons/logo.png", "icons/icon-192.png", "icons/badge-96.png",
];

self.addEventListener("install", (e) => {
  // „reload“ = obísť HTTP cache prehliadača, nech sa uloží naozaj nová verzia
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SUBORY.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((k) => Promise.all(k.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// Aplikácia sa otvorí hneď z telefónu (bez čakania na GitHub – inak čierna obrazovka na iPhone).
// Nová verzia príde cez nový sw.js (zmena VERZIA) – stiahne sa na pozadí a použije pri ďalšom otvorení.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.includes("/data/")) return; // dáta vždy čerstvé, bez cache
  const kluc = e.request.mode === "navigate" ? "./" : e.request;
  e.respondWith(
    caches.match(kluc, { ignoreSearch: true }).then((zCache) => {
      if (zCache) return zCache;
      return fetch(e.request).then((r) => {
        if (r.ok) { const kopia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, kopia)); }
        return r;
      });
    })
  );
});

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data && e.data.text() }; }
  const nadpis = d.title || "Notifikátor videohry.tv";
  e.waitUntil(Promise.all([
    self.registration.showNotification(nadpis, {
      body: d.body || "Niečo pribudlo na sklade.",
      icon: "icons/icon-192.png",
      badge: "icons/badge-96.png",
      tag: d.tag || "novinky",
      data: { url: d.url || "./" },
    }),
    self.navigator && self.navigator.setAppBadge ? self.navigator.setAppBadge().catch(() => {}) : null,
    self.clients.matchAll({ type: "window" }).then((cl) => cl.forEach((c) => c.postMessage("novinky"))),
  ]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const ciel = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cl) => {
      for (const c of cl) if (c.url.startsWith(self.registration.scope)) return c.focus();
      return self.clients.openWindow(ciel);
    })
  );
});
