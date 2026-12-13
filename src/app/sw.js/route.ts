// The service worker for alerts on a phone or computer (web push): it shows each alert, opens the
// alert's page when it's tapped, and keeps the device subscribed when the browser renews its
// subscription. It does nothing else (no caching, no fetch handler), so pages load exactly as they
// would without it. The scoring console has a worker of its own, under /score.

const WORKER = String.raw`
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : '' }; }
  var opts = {
    body: d.body || '',
    icon: d.icon || '/brand/icon-192.png',
    badge: d.badge || '/brand/icon-192.png',
    data: { url: d.url || '/' },
    timestamp: d.ts || Date.now()
  };
  if (d.tag) { opts.tag = d.tag; opts.renotify = true; }
  e.waitUntil(self.registration.showNotification(d.title || 'Hockey alert', opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = self.location.origin + '/';
  try {
    var u = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
    if (u.protocol === 'https:' || u.protocol === 'http:') url = u.href;
  } catch (err) {}
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) if (list[i].url === url && 'focus' in list[i]) return list[i].focus();
    if (self.clients.openWindow) return self.clients.openWindow(url);
  }));
});

function urlKey(b64) {
  var pad = '='.repeat((4 - (b64.length % 4)) % 4);
  var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  var out = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

self.addEventListener('pushsubscriptionchange', function (e) {
  var old = e.oldSubscription || null;
  e.waitUntil((e.newSubscription ? Promise.resolve(e.newSubscription) : fetch('/api/push/key').then(function (r) { return r.json(); }).then(function (k) {
    return self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlKey(k.publicKey) });
  })).then(function (sub) {
    return fetch('/api/push/renew', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old: old ? old.endpoint : null, sub: sub.toJSON() })
    });
  }).catch(function () {}));
});
`;

export function GET() {
  return new Response(WORKER, {
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Service-Worker-Allowed': '/',
    },
  });
}
