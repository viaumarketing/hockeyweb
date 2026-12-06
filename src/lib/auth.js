'use strict';
const crypto = require('crypto');
const { get, run, quiet } = require('../db');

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

// The same check off the main thread, so sign-ins never hold up the site. An unknown account is
// checked against a made-up hash, so the answer takes as long either way.
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));
function checkPassword(pw, stored) {
  const real = !!stored && stored.startsWith('scrypt$');
  const [, salt, h] = (real ? stored : DUMMY_HASH).split('$');
  return new Promise((resolve, reject) => crypto.scrypt(String(pw), salt, 64, (err, a) => {
    if (err) return reject(err);
    const b = Buffer.from(h, 'hex');
    resolve(real && a.length === b.length && crypto.timingSafeEqual(a, b));
  }));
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

// The database keeps only a hash of each session token, so a copy of it can't be used to sign in.
const tokenHash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function sessionToken(req) {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  return t && /^[a-f0-9]{64}$/.test(t) ? t : null;
}

function createSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 86400 * 1000;
  quiet(() => {
    run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', tokenHash(token), userId, expires);
    run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
    run('UPDATE users SET last_login_at = ? WHERE id = ?', Date.now(), userId);
  });
  const secure = req.secure ? '; Secure' : '';
  res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
}

function destroySession(req, res) {
  const token = sessionToken(req);
  if (token) quiet(() => run('DELETE FROM sessions WHERE token IN (?, ?)', tokenHash(token), token));
  res.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

// Sign a user out everywhere, except (optionally) on the device making this request.
function endSessions(userId, keepReq) {
  const token = keepReq && sessionToken(keepReq);
  quiet(() => {
    if (token) run('DELETE FROM sessions WHERE user_id = ? AND token NOT IN (?, ?)', userId, tokenHash(token), token);
    else run('DELETE FROM sessions WHERE user_id = ?', userId);
  });
}

function loadUser(req, res, next) {
  const token = sessionToken(req);
  req.user = null;
  if (token) {
    // sessions started before tokens were hashed are still found by the token itself
    const row = get(`SELECT u.id, u.email, u.name, u.role, u.team_id, u.email_verified, u.totp_on FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token IN (?, ?) AND s.expires_at > ?`, tokenHash(token), token, Date.now());
    if (row) req.user = { ...row };
  }
  res.locals.user = req.user;
  next();
}

// League staff sign in to the office; fans have an account on the public site only.
const STAFF_ROLES = ['admin', 'team', 'scorekeeper'];
const isStaff = u => !!u && STAFF_ROLES.includes(u.role);
const isAdmin = u => !!u && u.role === 'admin';
// where an account goes after signing in, when no page asked for it
const homeFor = u => (isStaff(u) ? '/admin' : '/account');
const canManageTeam = (u, teamId) => !!u && (u.role === 'admin' || (u.role === 'team' && !!u.team_id && u.team_id === Number(teamId)));
const canScore = (u, game) => !!u && (u.role === 'admin' || u.role === 'scorekeeper'
  || (u.role === 'team' && !!u.team_id && game && (u.team_id === game.home_team_id || u.team_id === game.away_team_id)));
// Who may add a player to a team and change its jersey numbers from a game's scoresheet: the
// league office and scorekeepers, for both teams; a team manager for their own team only (it is
// the team's roster, and they keep it). Whether the game is still open to changes is resultLock's.
const mayEditGameRoster = (u, game, teamId) => canScore(u, game)
  && (u.role === 'admin' || u.role === 'scorekeeper' || (u.role === 'team' && u.team_id === Number(teamId)));
// Why a user who can see a game's scoresheet may not change it (null when they may): a team
// manager can score their own team's games until they are final, and only the league office
// changes a past season's games, or a game whose sheet the referee signed.
function resultLock(u, game) {
  if (!u || u.role === 'admin') return null;
  const cur = require('./settings').currentSeason();
  if (!cur || game.season_id !== cur.id) return 'This game is from a past season. Only the league office can change it.';
  // the referee signed the game sheet (officials.js)
  if (game.official_at) return 'The game sheet is signed and official. Only the league office can change it now.';
  if (u.role === 'team' && game.status === 'final') return 'This game is final. Ask the league office or a scorekeeper to change it.';
  return null;
}
const canChangeResult = (u, game) => canScore(u, game) && !resultLock(u, game);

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

// Login throttle: failed sign-ins are counted per address and per account, so neither guessing
// from many addresses nor many accounts from one address gets far.
const FAIL_WINDOW = 15 * 60 * 1000;
const fails = new Map();   // 'ip:<address>' or 'email:<email>' -> times of failed sign-ins
function recentFails(key, now) {
  const a = (fails.get(key) || []).filter(t => now - t < FAIL_WINDOW);
  if (a.length) fails.set(key, a); else fails.delete(key);
  return a.length;
}
const loginEmail = req => String((req.body && req.body.email) || '').trim().toLowerCase().slice(0, 200);
function loginThrottle(req, res, next) {
  const now = Date.now();
  if (fails.size > 5000) for (const k of [...fails.keys()]) recentFails(k, now);
  const email = loginEmail(req);
  if (recentFails('ip:' + req.ip, now) >= 20 || (email && recentFails('email:' + email, now) >= 8)) {
    res.set('Cache-Control', 'no-store');
    res.locals.noindex = true;
    return res.status(429).render('public/login', { title: 'Sign in', next: '', email: loginEmail(req), error: 'Too many sign-in attempts. Wait 15 minutes, then try again, or choose "Forgot your password?".' });
  }
  next();
}
function recordFailedLogin(req) {
  const now = Date.now(), email = loginEmail(req);
  for (const k of ['ip:' + req.ip, email ? 'email:' + email : null]) {
    if (!k) continue;
    const a = fails.get(k) || [];
    a.push(now);
    fails.set(k, a);
  }
}
function clearFailedLogins(req) { fails.delete('email:' + loginEmail(req)); }

module.exports = {
  hashPassword, verifyPassword, checkPassword, parseCookies, tokenHash, createSession, destroySession, endSessions, loadUser,
  STAFF_ROLES, isStaff, homeFor, isAdmin, canManageTeam, canScore, mayEditGameRoster, canChangeResult, resultLock, requireLogin, requireRole, sameOrigin, loginThrottle, recordFailedLogin, clearFailedLogins,
};
