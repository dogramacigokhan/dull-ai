// Dull's service worker (d-0150): shows web pushes and opens Dull when one is tapped. Nothing else: no fetch handler,
// so no caching and no offline mode. Plain JS, copied as is to dist/sw.js (served at /sw.js, scope "/"); the page
// registers it in web/src/lib/push.ts. A push carries a WebPushPayload (shared/types.ts).

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Every push shows a notification: a push that shows none can cost the subscription (iOS revokes it).
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    const data = event.data ? event.data.json() : null;
    if (data && typeof data === "object") payload = data;
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const text = (value) => (typeof value === "string" ? value : "");
  const tag = text(payload.tag) || undefined;
  event.waitUntil(
    self.registration.showNotification(text(payload.title) || "Dull", {
      body: text(payload.body),
      tag,
      renotify: !!tag,
      silent: !!payload.silent,
      icon: "/icon-192.png",
      data: { url: text(payload.url) || "/" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data && event.notification.data.url));
});

/**
 * Another origin (a build's Install link) opens as is. An in-app path goes to an open Dull window (it navigates
 * there itself on "dull:open"), else opens a new one.
 */
async function open(url) {
  let target;
  try {
    target = new URL(url || "/", self.location.origin);
  } catch {
    target = new URL("/", self.location.origin);
  }
  if (target.origin !== self.location.origin) return self.clients.openWindow(target.href);
  const path = target.pathname + target.search + target.hash;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const client = windows.find((c) => new URL(c.url).origin === self.location.origin);
  if (!client) return self.clients.openWindow(path);
  client.postMessage({ type: "dull:open", url: path });
  return client.focus().catch(() => undefined);
}
