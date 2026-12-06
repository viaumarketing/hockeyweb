'use strict';
// Signing in and out: one page for everyone. League staff go on to the office, fans to their
// account (or, either way, back to the page that sent them here).
const express = require('express');
const { get } = require('../db');
const { checkPassword, createSession, destroySession, homeFor, loginThrottle, recordFailedLogin, clearFailedLogins } = require('../lib/auth');
const twostep = require('../lib/twostep');

const router = express.Router();

// Where to go after signing in: a path on this site only. Browsers treat "/\evil.example" and
// "//evil.example" as other sites, so backslashes, a second slash and control characters are refused.
function safeNext(n, fallback = '/admin') {
  return typeof n === 'string' && n.length <= 500 && /^\/(?![\/\\])/.test(n) && !/[\\\s\x00-\x1f]/.test(n) ? n : fallback;
}

const page = (res, code, { next = '', email = '', error = '' } = {}) => {
  res.set('Cache-Control', 'no-store');
  res.locals.noindex = true;
  res.status(code).render('public/login', { title: 'Sign in', next, email, error });
};

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next, homeFor(req.user)));
  page(res, 200, { next: safeNext(req.query.next, '') });
});

router.post('/login', loginThrottle, async (req, res) => {
  const email = String(req.body.email || '').trim().slice(0, 200);
  const user = email ? get('SELECT * FROM users WHERE lower(email) = lower(?)', email) : null;
  if (!(await checkPassword(req.body.password || '', user && user.password_hash))) {
    recordFailedLogin(req);
    return page(res, 401, { next: safeNext(req.body.next, ''), email, error: 'Incorrect email or password.' });
  }
  // two-step sign-in: the code from their phone app comes next (the failed sign-ins counted for the
  // account stay counted until the code is right, so the password alone gets no more guesses)
  if (twostep.isOn(user)) {
    twostep.ticket(res, req, user);
    const next = safeNext(req.body.next, '');
    return res.redirect(`/login/code${next ? '?next=' + encodeURIComponent(next) : ''}`);
  }
  clearFailedLogins(req);
  createSession(res, req, user.id);
  res.redirect(safeNext(req.body.next, homeFor(user)));
});

// The second step: the code from the app, or a backup code
const codePage = (res, code, { next = '', error = '', email = '' } = {}) => {
  res.set('Cache-Control', 'no-store');
  res.locals.noindex = true;
  res.status(code).render('public/login-code', { title: 'Two-step sign-in', next, error, email });
};
router.get('/login/code', (req, res) => {
  const t = twostep.ticketUser(req);
  if (!t) return page(res, 200, { next: safeNext(req.query.next, ''), error: req.user ? '' : 'Sign in again: the sign-in took longer than 10 minutes, or it ended.' });
  codePage(res, 200, { next: safeNext(req.query.next, ''), email: t.user.email });
});
router.post('/login/code', (req, res, next) => {
  // the sign-in limits count against the account the ticket is for
  const t = twostep.ticketUser(req);
  req.body.email = t ? t.user.email : '';
  req.twostep = t;
  next();
}, loginThrottle, async (req, res) => {
  const t = req.twostep, nxt = safeNext(req.body.next, '');
  if (!t) return page(res, 401, { next: nxt, error: 'Sign in again: the sign-in took longer than 10 minutes, or it ended.' });
  // a backup code used up at sign-in isn't a change anyone made (even if someone else is signed in here)
  const r = await require('../lib/history').outside(() => twostep.verify(t.user, req.body.code));
  if (!r.ok) {
    recordFailedLogin(req);
    const left = twostep.wrong(t.hash);
    if (!left) {
      twostep.endTicket(res, t.hash);
      twostep.warn(t.user);
      return page(res, 401, { next: nxt, email: t.user.email, error: `That was ${twostep.TRIES} wrong codes, so this sign-in has stopped. Sign in again.` });
    }
    return codePage(res, 401, { next: nxt, email: t.user.email, error: `That code isn't right. ${left === 1 ? 'One more try' : `${left} more tries`}, then you'll sign in again.` });
  }
  twostep.endTicket(res, t.hash);
  clearFailedLogins(req);
  createSession(res, req, t.user.id);
  if (r.backup) {
    const msg = `You signed in with a backup code. ${r.left === 1 ? 'One is' : r.left ? `${r.left} are` : 'None are'} left: make new ones under My Account.`;
    res.append('Set-Cookie', `hw_flash=${encodeURIComponent((r.left > 2 ? 'o' : 'e') + msg)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=120`);
  }
  res.redirect(nxt || homeFor(t.user));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

module.exports = router;
module.exports.safeNext = safeNext;
