/* Service worker for iPhone PWA & Web Push (Step 10) */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : { title: "Grok Bot", body: "Desk update" };
  event.waitUntil(
    self.registration.showNotification(data.title || "Grok Bot", {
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
