/* The league's service worker: it shows the alerts the site sends (a goal, a final score...) and
   opens the right page when one is tapped. It doesn't keep copies of pages: the site works as it
   always does. Served at /sw.js (see routes/alerts.js). */
'use strict';

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  var opts = { body: d.body || '', data: { url: d.url || '/' } };
  if (d.tag) { opts.tag = d.tag; opts.renotify = true; }   // the newest alert of a game replaces the last
  if (d.icon) opts.icon = d.icon;
  if (d.ts) opts.timestamp = d.ts;
  e.waitUntil(self.registration.showNotification(d.title || 'Hockey', opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin);
  if (url.origin !== self.location.origin) url = new URL('/', self.location.origin);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].url === url.href && 'focus' in list[i]) return list[i].focus();
    }
    return self.clients.openWindow(url.href);
  }));
});

// The push service gave this browser a new address: tell the site, so alerts keep coming
self.addEventListener('pushsubscriptionchange', function (e) {
  var old = e.oldSubscription;
  var next = e.newSubscription ? Promise.resolve(e.newSubscription)
    : self.registration.pushManager.subscribe(old && old.options ? old.options : { userVisibleOnly: true });
  e.waitUntil(next.then(function (sub) {
    return fetch('/push/renew', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ old: old ? old.endpoint : '', sub: sub.toJSON() }),
    });
  }).catch(function () { /* turned on again from the account page next time */ }));
});
