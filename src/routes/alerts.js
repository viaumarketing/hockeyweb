'use strict';
// Alerts: the service worker that shows them, turning them on and off on a phone or computer,
// choosing which ones (the account page), and the link in alert emails that stops them.
const fs = require('fs');
const path = require('path');
const express = require('express');
const auth = require('../lib/auth');
const notify = require('../lib/notify');
const acct = require('../lib/accounts');
const { back } = require('./admin-util');

const router = express.Router();

// The service worker: served from the top of the site, not /static, so it can show alerts whatever
// page is open. Browsers look for a new version on each visit.
const SW = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'sw.js'), 'utf8');
router.get('/sw.js', (req, res) => {
  res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }).type('application/javascript').send(SW);
});

const limits = {
  on: acct.limiter(60 * 60000, 30),     // devices turned on, per account an hour
  test: acct.limiter(10 * 60000, 6),    // test alerts, per account in 10 minutes
  renew: acct.limiter(60 * 60000, 60),  // new addresses from service workers, per internet address an hour
};

// The push service moved a browser's alerts to a new address: its service worker says so
router.post('/push/renew', (req, res) => {
  if (!limits.renew.take(req.ip)) return res.status(429).json({ error: 'Too many requests' });
  const ok = notify.renew(req.body && req.body.old, req.body && req.body.sub);
  res.status(ok ? 200 : 404).json({ ok });
});

// ---------- the account page ----------
router.use(['/account/alerts', '/account/push'], auth.requireLogin, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// staff change their alerts from the league office's account page too
const backTo = req => `${req.body.back === '/admin/account' ? '/admin/account' : '/account'}#alerts`;
const wantsJson = req => req.is('application/json') || String(req.get('Accept') || '').includes('application/json');

router.post('/account/alerts', (req, res) => {
  notify.setPrefs(req.user.id, req.body);
  back(res, backTo(req), 'Your alerts are saved.');
});

// the message at the top of the page the browser loads next (as back() leaves it)
const flash = (res, msg) => res.append('Set-Cookie', `hw_flash=${encodeURIComponent(`o${msg}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=120`);

// This browser's subscription: { subscription: { endpoint, keys: { p256dh, auth } }, test: a first
// alert, to show it works }
router.post('/account/push', (req, res) => {
  if (!limits.on.take(`u${req.user.id}`)) return res.status(429).json({ error: 'Too many tries. Wait an hour, then try again.' });
  const d = notify.addDevice(req.user.id, req.body && req.body.subscription, req.get('User-Agent'));
  if (!d) return res.status(400).json({ error: "This browser gave an alert address that can't be used. Try again, or try another browser." });
  if (req.body.test === true) notify.test(req.user.id, d.id).catch(() => { /* the device list shows how it went */ });
  flash(res, `Alerts are on for this device (${d.device}).${req.body.test === true ? ' A test alert is on its way.' : ''}`);
  res.json({ ok: true, device: d });
});

router.post('/account/push/delete', (req, res) => {
  const n = notify.removeDevice(req.user.id, { id: req.body.id, endpoint: req.body.endpoint });
  const msg = n ? 'Alerts are off for that device.' : 'Alerts were already off for that device.';
  if (wantsJson(req)) { flash(res, msg); return res.json({ ok: true, removed: n }); }
  back(res, backTo(req), msg);
});

router.post('/account/push/test', async (req, res) => {
  const json = wantsJson(req);
  if (!limits.test.take(`u${req.user.id}`)) {
    const error = 'You sent several test alerts just now. Wait a few minutes, then try again.';
    return json ? res.status(429).json({ error }) : back(res, backTo(req), error, true);
  }
  const r = await notify.test(req.user.id, Number(req.body.id) || null);
  if (json) return res.json({ ok: true, ...r });
  if (!r.devices) return back(res, backTo(req), 'Turn alerts on for a phone or computer first.', true);
  if (r.delivered) return back(res, backTo(req), `A test alert is on its way to ${r.delivered === 1 ? 'your device' : `${r.delivered} devices`}.`);
  back(res, backTo(req), r.gone ? 'That device had turned alerts off, so it was removed. Turn alerts on again on it.' : "The test alert couldn't be sent. Try again in a few minutes.", true);
});

// ---------- the link in alert emails ----------
const signed = q => notify.checkUnsub(q.u, q.k, q.t);

// Opening the link only asks (mail programs open links to check them); the button stops the emails
router.get('/alerts/off', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.locals.noindex = true;
  const x = signed(req.query);
  if (!x) {
    return res.status(400).render('public/notice', {
      title: "This link doesn't work", button: { label: 'My alerts', url: '/account#alerts' },
      lines: ['It may have been cut short when it was copied. You can choose which emails you get on your account page.'],
    });
  }
  res.render('public/alerts-off', { title: 'Stop these emails', x, email: acct.masked(x.user.email), token: String(req.query.t), allToken: notify.unsubToken(x.user.id, 'all') });
});

function stop(x) {
  notify.turnOff(x.user.id, x.kind);
  return x.kind === 'all' ? 'You won\'t get any more alert emails.' : `You won't get any more ${x.name}.`;
}

// A mail program's own "unsubscribe" button (RFC 8058) posts from anywhere, so this is mounted
// before the check that requests come from this site; the link's signature is what counts
function oneClick(req, res, next) {
  if (!req.body || req.body['List-Unsubscribe'] !== 'One-Click') return next();
  const x = signed({ ...req.body, ...req.query });
  if (!x) return res.status(400).type('text/plain').send('This link is not valid.');
  res.type('text/plain').send(stop(x));
}

router.post('/alerts/off', (req, res) => {
  const x = signed({ ...req.query, ...req.body });
  if (!x) return res.status(400).render('public/notice', { title: "This link doesn't work", lines: ['You can choose which emails you get on your account page.'], button: { label: 'My alerts', url: '/account#alerts' } });
  res.render('public/notice', { title: 'Done', lines: [stop(x), 'You can turn alert emails back on, and choose which ones you get, on your account page.'], button: { label: 'My alerts', url: '/account#alerts' } });
});

module.exports = router;
module.exports.oneClick = oneClick;
