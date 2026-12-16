// Away Chess service worker: notifications only. It caches nothing, so the app is never served out of date:
// a stale copy of a page that moves money is worse than no page.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// A notification sent by the notifier (tools/notify): { title, body, url, tag }.
self.addEventListener("push", (event) => {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    message = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      // Don't announce what the player is already looking at.
      const url = new URL(message.url || "/", self.location.origin).href;
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (open.some((c) => c.url === url && c.visibilityState === "visible" && c.focused)) return;
      await self.registration.showNotification(message.title || "Away Chess", {
        body: message.body || "",
        tag: message.tag,
        renotify: !!message.tag,
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-96.png",
        data: { url },
      });
    })()
  );
});

// Tapping it opens the game: in a window that is already open if there is one.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.location.origin + "/";
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const c of open) {
        if (new URL(c.url).origin !== self.location.origin) continue;
        await c.focus();
        // navigate() only works on a page this worker controls; otherwise open the game alongside.
        return c.navigate(url).catch(() => self.clients.openWindow(url));
      }
      return self.clients.openWindow(url);
    })()
  );
});
