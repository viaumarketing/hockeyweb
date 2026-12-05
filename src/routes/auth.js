'use strict';
// Signing in and out: one page for everyone. League staff go on to the office, fans to their
// account (or, either way, back to the page that sent them here).
const express = require('express');
const { get } = require('../db');
const { checkPassword, createSession, destroySession, homeFor, loginThrottle, recordFailedLogin, clearFailedLogins } = require('../lib/auth');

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
  clearFailedLogins(req);
  createSession(res, req, user.id);
  res.redirect(safeNext(req.body.next, homeFor(user)));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

module.exports = router;
module.exports.safeNext = safeNext;
