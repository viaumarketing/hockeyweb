'use strict';
const crypto = require('crypto');
const { get, run } = require('../db');

const COOKIE = 'hw_sid';
const SESSION_DAYS = 14;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${h}`;
}

function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, h] = stored.split('$');
  const a = crypto.scryptSync(String(pw), salt, 64);
  const b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

function createSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 86400 * 1000;
  run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, userId, expires);
  run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function destroySession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function loadUser(req, res, next) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  req.user = null;
  if (token && /^[a-f0-9]{64}$/.test(token)) {
    const row = get(`SELECT u.id, u.email, u.name, u.role, u.team_id FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires_at > ?`, token, Date.now());
    if (row) req.user = { ...row };
  }
  res.locals.user = req.user;
  next();
}

const isAdmin = u => !!u && u.role === 'admin';
const canManageTeam = (u, teamId) => !!u && (u.role === 'admin' || (u.role === 'team' && u.team_id === Number(teamId)));
const canScore = (u, game) => !!u && (u.role === 'admin' || u.role === 'scorekeeper'
  || (u.role === 'team' && game && (u.team_id === game.home_team_id || u.team_id === game.away_team_id)));

function requireLogin(req, res, next) {
  if (req.user) return next();
  if (req.path.startsWith('/api/') || req.xhr || (req.headers.accept || '').includes('application/json')) {
    return res.status(401).json({ error: 'Login required' });
  }
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (req.user && roles.includes(req.user.role)) return next();
    const e = new Error('You do not have permission to do that.');
    e.status = 403;
    next(e);
  };
}

// Reject cross-site state-changing requests (defence in depth alongside SameSite cookies).
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const src = req.headers.origin || req.headers.referer;
  if (!src) return next();
  try {
    if (new URL(src).host === req.headers.host) return next();
  } catch { /* fall through */ }
  res.status(403).send('Cross-site request blocked');
}

// Tiny in-memory login throttle
const attempts = new Map();
function loginThrottle(req, res, next) {
  const key = req.ip;
  const now = Date.now();
  const a = (attempts.get(key) || []).filter(t => now - t < 15 * 60 * 1000);
  attempts.set(key, a);
  if (a.length >= 10) return res.status(429).send('Too many login attempts. Try again in a few minutes.');
  next();
}
function recordFailedLogin(req) {
  const a = attempts.get(req.ip) || [];
  a.push(Date.now());
  attempts.set(req.ip, a);
}

module.exports = {
  hashPassword, verifyPassword, parseCookies, createSession, destroySession, loadUser,
  isAdmin, canManageTeam, canScore, requireLogin, requireRole, sameOrigin, loginThrottle, recordFailedLogin,
};
