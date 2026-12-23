self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() ?? 'A wicket just fell.' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Wicket!', {
    body: data.body || 'A wicket has fallen in the live match.',
    icon: '/icon.svg',
    badge: '/icon.svg',
    tag: data.tag || 'krikbuzz-wicket',
    renotify: true,
    data: { url: data.url || '/?match=demo' },
    actions: [{ action: 'open', title: 'Open match' }],
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = new URL('/?match=demo', self.location.origin).href;
  try {
    const requested = new URL(event.notification.data?.url || target, self.location.origin);
    if (requested.origin === self.location.origin) target = requested.href;
  } catch { /* Keep the default match URL for malformed payloads. */ }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    const existing = windows.find((client) => client.url.startsWith(self.location.origin));
    if (existing) { existing.navigate(target); return existing.focus(); }
    return self.clients.openWindow(target);
  }));
});
