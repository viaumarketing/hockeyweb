/* Alerts on this phone or computer, from the account page. The browser asks the person first; once
   they allow it, it gives the site an address at its push service (Google's, Apple's, Mozilla's...),
   which the site keeps (routes/alerts.js) and sends alerts to. The service worker (/sw.js) shows them. */
(function () {
  'use strict';
  var box = document.querySelector('[data-alerts]');
  if (!box) return;
  var key = box.getAttribute('data-key');
  var mine = [];
  try { mine = JSON.parse(box.getAttribute('data-devices') || '[]'); } catch (e) { mine = []; }
  var part = function (n) { return box.querySelector('[data-al-' + n + ']'); };
  var state = part('state');
  var sub = null;

  var say = function (t, bad) { state.textContent = t; state.classList.toggle('al-bad', !!bad); };
  var show = function (names) {
    ['on', 'off', 'test', 'ios', 'blocked'].forEach(function (n) { var x = part(n); if (x) x.hidden = names.indexOf(n) < 0; });
  };
  var ua = navigator.userAgent || '';
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var phone = /iPhone|Android.*Mobile/.test(ua) ? 'phone' : /iPad|Android|Tablet/.test(ua) || ios ? 'tablet' : 'computer';

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    // an iPhone shows alerts only for sites added to the Home Screen (iOS 16.4 and later)
    if (ios) { say('To get alerts on this ' + phone + ', add the league to your Home Screen first.'); show(['ios']); }
    else { say("This browser can't show alerts. Try Chrome, Edge, Firefox or Safari."); show([]); }
    return;
  }

  // the site's public key, as the browser wants it
  var bytes = function (b64) {
    var s = atob((b64 + new Array((4 - b64.length % 4) % 4 + 1).join('=')).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  };
  // a subscription made with another key (the site's key changed) has to be made again
  var sameKey = function (s) {
    var k = s && s.options && s.options.applicationServerKey;
    if (!k) return true;
    var a = new Uint8Array(k), b = bytes(key);
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  var post = function (url, body) {
    return fetch(url, {
      method: 'POST', credentials: 'same-origin', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.');
        return j;
      });
    });
  };
  var device = function () {
    for (var i = 0; i < mine.length; i++) if (sub && mine[i].endpoint === sub.endpoint) return mine[i];
    return null;
  };

  function refresh() {
    var d = device();
    var row = d && document.querySelector('[data-device="' + d.id + '"] [data-this-device]');
    if (row) row.hidden = false;
    if (d && Notification.permission === 'granted') { say('Alerts are on for this ' + phone + '.'); show(['test', 'off']); }
    else if (Notification.permission === 'denied') { say('Alerts are blocked for this site in this browser.', true); show(['blocked']); }
    else { say('Get alerts on this ' + phone + ' for goals, final scores and more.'); show(['on']); }
  }

  // the service worker is put in when alerts are turned on; until then there's nothing to look at
  var ready = function () {
    return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function () { return navigator.serviceWorker.ready; });
  };
  navigator.serviceWorker.getRegistration('/').then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; })
    .then(function (s) { sub = s; refresh(); })
    .catch(function () { say("Alerts can't be turned on in this browser window (a private window, or a setting blocks them).", true); show([]); });

  var busy = function (b, on) { b.disabled = on; b.setAttribute('aria-busy', String(on)); };

  part('on').addEventListener('click', function () {
    var b = this;
    busy(b, true);
    say('Turning alerts on…');
    // the browser's own question first (it has to come from this tap)
    var asked = Notification.permission === 'granted' ? Promise.resolve('granted') : new Promise(function (done) {
      var p = Notification.requestPermission(done);
      if (p && p.then) p.then(done);
    });
    asked.then(function (perm) {
      if (perm !== 'granted') throw new Error(perm === 'denied' ? 'blocked' : "Alerts weren't allowed. Tap the button again and choose Allow.");
      return ready();
    }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (s) {
        if (s && sameKey(s)) return s;
        var make = function () { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); };
        return s ? s.unsubscribe().then(make, make) : make();
      });
    }).then(function (s) {
      sub = s;
      return post('/account/push', { subscription: s.toJSON(), test: true });
    }).then(function () {
      location.reload();   // the site says what happened at the top of the page
    }).catch(function (e) {
      busy(b, false);
      if (e && e.message === 'blocked') return refresh();
      var msg = e && e.message;
      if (!msg || e.name === 'AbortError' || e.name === 'NotAllowedError' || e.name === 'InvalidStateError') msg = "Alerts couldn't be turned on. Try again.";
      say(msg, true);
    });
  });

  part('off').addEventListener('click', function () {
    var b = this, s = sub;
    busy(b, true);
    (s ? s.unsubscribe() : Promise.resolve()).catch(function () { /* the site forgets it anyway */ })
      .then(function () { return post('/account/push/delete', { endpoint: s ? s.endpoint : '' }); })
      .then(function () { location.reload(); }, function (e) { busy(b, false); say(e.message, true); });
  });

  part('test').addEventListener('click', function () {
    var b = this, d = device();
    busy(b, true);
    post('/account/push/test', { id: d ? d.id : 0 }).then(function (j) {
      busy(b, false);
      if (j.delivered) say('Test alert sent. It should show in a few seconds.');
      else if (j.gone) { say('This ' + phone + " had stopped taking alerts. Turn them on again.", true); sub = null; mine = []; show(['on']); }
      else say("The test alert couldn't be sent. Try again in a few minutes.", true);
    }, function (e) { busy(b, false); say(e.message, true); });
  });
}());
