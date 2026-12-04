'use strict';
const express = require('express');
const { get } = require('../db');
const { verifyPassword, createSession, destroySession, loginThrottle, recordFailedLogin } = require('../lib/auth');

const router = express.Router();

function safeNext(n) {
  return typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/admin';
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next));
  res.render('admin/login', { title: 'Sign in', next: safeNext(req.query.next), error: '' });
});

router.post('/login', loginThrottle, (req, res) => {
  const email = String(req.body.email || '').trim();
  const user = email && get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !verifyPassword(req.body.password || '', user.password_hash)) {
    recordFailedLogin(req);
    return res.status(401).render('admin/login', { title: 'Sign in', next: safeNext(req.body.next), error: 'Incorrect email or password.' });
  }
  createSession(res, req, user.id);
  res.redirect(safeNext(req.body.next));
});

router.post('/logout', (req, res) => {
  destroySession(req, res);
  res.redirect('/');
});

module.exports = router;
