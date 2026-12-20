/* Service worker v2.0.10 - network-first with a timeout, offline fallback from cache.
   Never blocks boot on a slow network, never caches cross-origin data (GitHub / ntfy / DexScreener). */
const CACHE = "desk-app-v2.0.10";
const SHELL = ["./"];
const NET_TIMEOUT_MS = 6000;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function fromCache(req) {
  return caches.match(req, { ignoreSearch: true }).then((m) => {
    if (m) return m;
    if (req.mode === "navigate") return caches.match("./", { ignoreSearch: true }).then((i) => i || Response.error());
    return Response.error();
  });
}

function networkFirst(req) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      fromCache(req).then(resolve);
    }, NET_TIMEOUT_MS);
    fetch(req).then((res) => {
      clearTimeout(timer);
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      if (!done) { done = true; resolve(res); }
    }).catch(() => {
      clearTimeout(timer);
      if (!done) { done = true; fromCache(req).then(resolve); }
    });
  });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // live data always goes straight to the network
  // v2.0.4: same-origin data snapshots (/d/...) and any JSON are never cached or served from cache
  if (url.pathname.indexOf("/d/") >= 0 || /\.json$/i.test(url.pathname) || url.pathname.indexOf("/api/") >= 0) return;
  e.respondWith(networkFirst(req));
});

self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : { title: "Desk", body: "Desk update" };
  event.waitUntil(
    self.registration.showNotification(data.title || "Desk", {
      body: data.body || "",
      icon: "icons/icon-192.png",
      data: { url: data.url || "./" },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "./";
  event.waitUntil(self.clients.openWindow(target));
});
