'use strict';
// Fan accounts: signing up, confirming the email address, choosing a new password, followed teams.
// Sign-in itself, sessions and the staff roles are in auth.js.
const crypto = require('crypto');
const { all, get, run, tx, quiet, insert } = require('../db');
const { tokenHash } = require('./auth');
const mail = require('./mail');
const { getSettings } = require('./settings');

const VERIFY_MS = 3 * 86400000;
const RESET_MS = 60 * 60000;
const MIN_PASSWORD = 8, MAX_PASSWORD = 200;

// ---- slowing down abuse: recent actions counted per key (an address, an account) ----
function limiter(windowMs, max) {
  const hits = new Map();
  const recent = (key, now) => {
    const a = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (a.length) hits.set(key, a); else hits.delete(key);
    return a;
  };
  return {
    // whether one more is allowed now (it is counted if so)
    take(key, now = Date.now()) {
      if (hits.size > 10000) for (const k of [...hits.keys()]) recent(k, now);
      const a = recent(key, now);
      if (a.length >= max) return false;
      a.push(now);
      hits.set(key, a);
      return true;
    },
    clear() { hits.clear(); },
  };
}
const limits = {
  signup: limiter(60 * 60000, 10),     // new accounts asked for from one internet address in an hour
  emailIp: limiter(60 * 60000, 20),    // account emails asked for from one internet address in an hour
  emailTo: limiter(60 * 60000, 3),     // emails of one kind to one email address in an hour
  confirm: limiter(15 * 60000, 10),    // password checks on the account page, per account
};

// Passwords are hashed off the main thread, so a sign-up never holds up the site.
function hashPasswordAsync(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve, reject) => crypto.scrypt(String(pw), salt, 64, (err, h) => (err ? reject(err) : resolve(`scrypt$${salt}$${h.toString('hex')}`))));
}
// what's wrong with a new password, or null
function passwordProblem(pw, email) {
  const p = String(pw || '');
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for your password.`;
  if (p.length > MAX_PASSWORD) return 'That password is too long.';
  if (email && p.trim().toLowerCase() === String(email).trim().toLowerCase()) return "Your password can't be your email address.";
  return null;
}
const normEmail = v => String(v == null ? '' : v).trim().toLowerCase().slice(0, 200);
const validEmail = e => e.length <= 200 && mail.EMAIL.test(e);

// ---- links sent by email ----
// A new link of a kind replaces the account's older one; expired links are cleared on the way.
function issueToken(user, kind, ttl) {
  const token = crypto.randomBytes(32).toString('hex'), now = Date.now();
  quiet(() => tx(() => {
    run('DELETE FROM user_tokens WHERE expires_at < ? OR (user_id = ? AND kind = ?)', now, user.id, kind);
    run('INSERT INTO user_tokens (token_hash, user_id, kind, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', tokenHash(token), user.id, kind, user.email, now + ttl, now);
  }));
  return token;
}
// The account a link is for, while it's good: not used, not expired, and sent to the address the
// account has now (a link to an old address stops working when the address changes).
function tokenUser(token, kind) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = get(`SELECT t.email AS sent_to, u.id, u.email, u.name, u.role, u.team_id, u.email_verified
    FROM user_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND t.kind = ? AND t.expires_at > ?`, tokenHash(token), kind, Date.now());
  if (!row || row.sent_to.toLowerCase() !== row.email.toLowerCase()) return null;
  const { sent_to, ...u } = row;   // eslint-disable-line no-unused-vars
  return u;
}
// Use a link up: true when it was still there (so two clicks can't both use it).
function useToken(token, kind) {
  return quiet(() => run('DELETE FROM user_tokens WHERE token_hash = ? AND kind = ?', tokenHash(token), kind)).changes > 0;
}
const clearTokens = (userId, kind) => quiet(() => (kind ? run('DELETE FROM user_tokens WHERE user_id = ? AND kind = ?', userId, kind) : run('DELETE FROM user_tokens WHERE user_id = ?', userId)));

// ---- emails ----
const league = () => getSettings().league_name;
const hello = u => `Hi ${String(u.name || '').trim().split(/\s+/)[0] || 'there'},`;
function sendVerify(user, req) {
  const url = `${mail.linkOrigin(req)}/account/verify?token=${issueToken(user, 'verify', VERIFY_MS)}`;
  return mail.send({
    to: user.email, kind: 'verify', userId: user.id,
    subject: `Confirm your email for ${league()}`, heading: 'Confirm your email address',
    lines: [hello(user), `Thanks for joining ${league()}. Confirm this is your email address so we can send you game alerts, receipts and password links.`],
    button: { label: 'Confirm my email', url },
    after: ["The link works for 3 days. If you didn't create this account, you can ignore this email."],
  });
}
function sendReset(user, req) {
  const url = `${mail.linkOrigin(req)}/reset?token=${issueToken(user, 'reset', RESET_MS)}`;
  return mail.send({
    to: user.email, kind: 'reset', userId: user.id,
    subject: `Choose a new password for ${league()}`, heading: 'Choose a new password',
    lines: [hello(user), `Someone (we hope you) asked to choose a new password for your ${league()} account.`],
    button: { label: 'Choose a new password', url },
    after: ["The link works once, for one hour. If you didn't ask for it, ignore this email: your password stays as it is."],
  });
}
// the new address, partly hidden: j…@example.com
const masked = e => String(e).replace(/^(.)[^@]*@/, '$1…@');
function sendEmailChanged(oldEmail, user) {
  return mail.send({
    to: oldEmail, kind: 'email-changed', userId: user.id,
    subject: `Your ${league()} email address was changed`, heading: 'Your email address was changed',
    lines: [hello(user), `The email address on your ${league()} account was changed to ${masked(user.email)}. Emails for the account go there from now on.`],
    after: [`If you didn't make this change, contact the league office${getSettings().contact_email ? ' at ' + getSettings().contact_email : ''} right away.`],
  });
}
function sendPasswordChanged(user) {
  return mail.send({
    to: user.email, kind: 'password-changed', userId: user.id,
    subject: `Your ${league()} password was changed`, heading: 'Your password was changed',
    lines: [hello(user), `The password for your ${league()} account was just changed, and other devices were signed out.`],
    after: [`If you didn't do this, choose a new password from the sign-in page ("Forgot your password?") and contact the league office.`],
  });
}

// ---- accounts ----
async function createFan({ email, name, password }) {
  const hash = await hashPasswordAsync(password);
  // the address may have been taken while the password was being hashed
  if (get('SELECT 1 FROM users WHERE lower(email) = ?', email)) return null;
  const id = insert('users', { email, name: name || null, role: 'fan', password_hash: hash, email_verified: 0 });
  return get('SELECT id, email, name, role, team_id, email_verified FROM users WHERE id = ?', id);
}
async function setPassword(userId, pw) {
  const hash = await hashPasswordAsync(pw);
  run('UPDATE users SET password_hash = ? WHERE id = ?', hash, userId);
  clearTokens(userId, 'reset');
}
function markVerified(userId) {
  run('UPDATE users SET email_verified = 1 WHERE id = ?', userId);
  clearTokens(userId, 'verify');
}

// ---- followed teams ----
const follows = userId => all('SELECT team_id FROM user_follows WHERE user_id = ?', userId).map(r => r.team_id);
function setFollows(userId, teamIds) {
  const ok = new Set(all('SELECT id FROM teams WHERE active = 1').map(t => t.id));
  const ids = [...new Set([].concat(teamIds || []).map(Number))].filter(id => ok.has(id));
  quiet(() => tx(() => {
    run('DELETE FROM user_follows WHERE user_id = ?', userId);
    for (const id of ids) run('INSERT INTO user_follows (user_id, team_id) VALUES (?, ?)', userId, id);
  }));
  return ids;
}
const followerCount = teamId => (get('SELECT COUNT(*) AS n FROM user_follows WHERE team_id = ?', teamId) || {}).n || 0;

module.exports = {
  limits, limiter, MIN_PASSWORD, hashPasswordAsync, passwordProblem, normEmail, validEmail,
  issueToken, tokenUser, useToken, clearTokens, sendVerify, sendReset, sendEmailChanged, sendPasswordChanged,
  createFan, setPassword, markVerified, follows, setFollows, followerCount, masked,
};
