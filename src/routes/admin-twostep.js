'use strict';
// Two-step sign-in in the league office: setting it up under My Account (a QR code for the phone
// app, then a code from it), backup codes, turning it off, and Users & Access: the league's rule for
// who must use it, and turning it off for someone whose phone is lost.
const express = require('express');
const { get } = require('../db');
const { checkPassword, endSessions, requireRole } = require('../lib/auth');
const { back, str, notFound } = require('./admin-util');
const twostep = require('../lib/twostep');
const { setSettings } = require('../lib/settings');

const router = express.Router();
const adminOnly = requireRole('admin');
const ACCOUNT = '/admin/account#two-step';

// The password again before anything that changes how the account signs in, so a computer left
// signed in isn't enough to take the account over. Wrong ones are limited, like sign-ins.
const WRONG_MAX = 5, WRONG_WINDOW = 15 * 60e3;
const wrongPw = new Map();   // user id -> times a wrong password was typed here
async function passwordError(req) {
  const id = req.user.id, now = Date.now();
  const a = (wrongPw.get(id) || []).filter(t => now - t < WRONG_WINDOW);
  if (a.length >= WRONG_MAX) return 'Too many wrong passwords. Wait 15 minutes, then try again.';
  const u = get('SELECT password_hash FROM users WHERE id = ?', id);
  if (u && await checkPassword(str(req.body.current), u.password_hash)) { wrongPw.delete(id); return null; }
  a.push(now);
  wrongPw.set(id, a);
  if (wrongPw.size > 5000) wrongPw.delete(wrongPw.keys().next().value);
  return 'That password is not right.';
}

const setupPage = (req, res, code, error = '') => {
  const secret = twostep.pending(req.user.id);
  if (!secret) return back(res, ACCOUNT, error || 'Start the setup again below.', true);
  res.status(code).render('admin/two-step', { title: 'Set up two-step sign-in', setup: twostep.setupInfo(req.user, secret), st: twostep.status(req.user.id), error });
};

// 1. the password, then a new secret waits for the phone
router.post('/account/two-step/start', async (req, res) => {
  const err = await passwordError(req);
  if (err) return back(res, ACCOUNT, err, true);
  twostep.start(req.user.id);
  res.redirect('/admin/account/two-step');
});
// 2. the QR code (or the key typed in), and a code from the app to show it worked
router.get('/account/two-step', (req, res) => setupPage(req, res, 200));
router.post('/account/two-step', async (req, res) => {
  const r = await twostep.confirm(req.user.id, req.body.code);
  if (r.twice) return back(res, ACCOUNT, 'Two-step sign-in is on. The button was pressed twice, so the page with your backup codes didn\'t show: choose "Make new backup codes" below to get a set.');
  if (r.error) return setupPage(req, res, 400, r.error);
  // devices signed in before, without a code, are signed out
  endSessions(req.user.id, req);
  res.render('admin/two-step-codes', { title: 'Your backup codes', codes: r.codes, fresh: true });
});

router.post('/account/two-step/codes', async (req, res) => {
  const err = await passwordError(req);
  if (err) return back(res, ACCOUNT, err, true);
  if (!twostep.status(req.user.id).on) return back(res, ACCOUNT, 'Two-step sign-in is off, so there are no backup codes.', true);
  res.render('admin/two-step-codes', { title: 'Your backup codes', codes: await twostep.newBackups(req.user.id), fresh: false });
});

router.post('/account/two-step/off', async (req, res) => {
  if (twostep.required(req.user)) return back(res, ACCOUNT, 'The league requires two-step sign-in for your account, so it stays on. For a new phone, choose "Set up on a new phone".', true);
  const err = await passwordError(req);
  if (err) return back(res, ACCOUNT, err, true);
  twostep.turnOff(req.user.id);
  back(res, '/admin/account', 'Two-step sign-in is off. You sign in with your password alone.');
});

// ---------- Users & Access ----------
router.post('/users/two-step-rule', adminOnly, (req, res) => {
  const v = str(req.body.totp_required);
  if (!Object.hasOwn(twostep.RULES, v)) return back(res, '/admin/users#two-step', 'Choose who must use two-step sign-in.', true);
  // an admin requires it of others only once their own account has it
  if (v && !twostep.status(req.user.id).on) return back(res, '/admin/users#two-step', 'Set up two-step sign-in for your own account first (My Account), then require it.', true);
  setSettings({ totp_required: v });
  const without = v ? get(`SELECT COUNT(*) AS n FROM users WHERE totp_on = 0 AND ${v === 'all' ? "role IN ('admin', 'team', 'scorekeeper')" : "role = 'admin'"}`).n : 0;
  back(res, '/admin/users#two-step', !v ? 'Saved: each person chooses whether to use two-step sign-in.'
    : `Saved. ${without ? `${without === 1 ? 'One account doesn\'t' : `${without} accounts don't`} have it yet: the league office opens for them once they set it up under My Account.` : 'Every account it covers already has it.'}`);
});

// someone's phone is lost or reset, and their backup codes too: an admin turns it off, and they
// set it up again
router.post('/users/:id/two-step-off', adminOnly, (req, res) => {
  const u = get("SELECT id, email, name, role, totp_on FROM users WHERE id = ? AND role != 'fan'", Number(req.params.id));
  if (!u) throw notFound();
  if (u.id === req.user.id) return back(res, '/admin/users', 'Turn off your own under My Account.', true);
  if (!u.totp_on) return back(res, '/admin/users', `Two-step sign-in is already off for ${u.name || u.email}.`, true);
  twostep.turnOff(u.id);
  // a lost phone may still be signed in
  endSessions(u.id);
  back(res, '/admin/users', `Two-step sign-in is off for ${u.name || u.email}, and they were signed out everywhere. They sign in with their password${twostep.required(u) ? ', then set it up again under My Account before the league office opens' : ''}.`);
});

module.exports = router;
