'use strict';
const express = require('express');
const { get } = require('../db');
const { checkPassword, createSession, destroySession, loginThrottle, recordFailedLogin, clearFailedLogins } = require('../lib/auth');

const router = express.Router();

// Where to go after signing in: a path on this site only. Browsers treat "/\evil.example" and
// "//evil.example" as other sites, so backslashes, a second slash and control characters are refused.
function safeNext(n) {
  return typeof n === 'string' && n.length <= 500 && /^\/(?![\/\\])/.test(n) && !/[\\\s\x00-\x1f]/.test(n) ? n : '/admin';
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next));
  res.render('admin/login', { title: 'Sign in', next: safeNext(req.query.next), error: '' });
});

router.post('/login', loginThrottle, async (req, res) => {
  const email = String(req.body.email || '').trim();
  const user = email ? get('SELECT * FROM users WHERE lower(email) = lower(?)', email) : null;
  if (!(await checkPassword(req.body.password || '', user && user.password_hash))) {
    recordFailedLogin(req);
    return res.status(401).render('admin/login', { title: 'Sign in', next: safeNext(req.body.next), error: 'Incorrect email or password.' });
  }
  clearFailedLogins(req);
  createSession(res, req, user.id);
  res.redirect(safeNext(req.body.next));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

module.exports = router;
module.exports.safeNext = safeNext;
