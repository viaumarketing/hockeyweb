'use strict';
// Two-step sign-in for league office accounts: after the password, a code from a phone app
// (totp.js), so a password guessed, reused from another site or read over a shoulder isn't
// enough to change scores, rosters or suspensions. Setting it up, the code step at sign-in, backup
// codes for a lost phone, and what the league requires (Users & Access).
const crypto = require('crypto');
const { get, run: loud, quiet } = require('../db');
// sign-in writes are read by no cached page: they leave the data version alone
const run = (sql, ...p) => quiet(() => loud(sql, ...p));
const totp = require('./totp');
const { tokenHash, parseCookies } = require('./auth');
const { getSettings } = require('./settings');

const STAFF = ['admin', 'team', 'scorekeeper'];
// Who must use it: '' nobody (each person chooses), 'admin' league admins, 'all' every office account
const RULES = { '': 'Each person chooses', admin: 'Required for league admins', all: 'Required for every office account' };
function required(u) {
  const r = getSettings().totp_required;
  return !!u && STAFF.includes(u.role) && (r === 'all' || (r === 'admin' && u.role === 'admin'));
}
const isOn = u => !!u && !!u.totp_on && !!u.totp_secret;
const status = userId => {
  const u = get('SELECT id, role, totp_on, totp_secret, totp_at, totp_backup FROM users WHERE id = ?', userId);
  return { on: isOn(u), since: u && u.totp_at, backupsLeft: u && isOn(u) ? totp.backupsLeft(u.totp_backup) : 0, required: required(u) };
};

// ---------- setting it up ----------
// A new secret waits (totp_pending) until a code from the app shows the phone has it; the one in
// use, if any, keeps working until then (moving to a new phone).
function start(userId) {
  const s = totp.newSecret();
  run('UPDATE users SET totp_pending = ? WHERE id = ?', s, userId);
  return s;
}
const pending = userId => (get('SELECT totp_pending FROM users WHERE id = ?', userId) || {}).totp_pending || null;
// { codes } when it's on; { twice } when the same code was sent twice (a double click) and the
// other one turned it on: its page, with the backup codes, is the one the browser didn't show.
async function confirm(userId, code) {
  const u = get('SELECT * FROM users WHERE id = ?', userId);
  if (!u) return { error: 'The setup was started again or ended. Start again below.' };
  if (!u.totp_pending) {
    if (u.totp_on && totp.check(u.totp_secret, code) != null) return { twice: true };
    return { error: 'The setup was started again or ended. Start again below.' };
  }
  const step = totp.check(u.totp_pending, code);
  if (step == null) return { error: "That code isn't right. Type the code the app shows now (the phone's clock must be set automatically)." };
  const codes = totp.newBackupCodes();
  const hashed = await totp.hashBackups(codes);
  const r = run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_on = 1, totp_at = ?, totp_step = ?, totp_backup = ? WHERE id = ? AND totp_pending = ?',
    Date.now(), step, hashed, userId, u.totp_pending);
  if (r.changes) return { codes };
  // something else happened while the codes were made: the same setup turned on by the other
  // press, or a new one started in another window (whose QR code is the one to use now)
  const now = get('SELECT totp_on, totp_secret FROM users WHERE id = ?', userId);
  if (now && now.totp_on && now.totp_secret === u.totp_pending) return { twice: true };
  return { error: 'The setup was started again in another window. Start again below.' };
}
async function newBackups(userId) {
  const codes = totp.newBackupCodes();
  run('UPDATE users SET totp_backup = ? WHERE id = ? AND totp_on = 1', await totp.hashBackups(codes), userId);
  return codes;
}
function turnOff(userId) {
  run('UPDATE users SET totp_on = 0, totp_secret = NULL, totp_backup = NULL, totp_pending = NULL, totp_step = NULL, totp_at = NULL WHERE id = ?', userId);
}

// ---------- signing in ----------
// The right password gets a ticket for the code step (a cookie, 10 minutes, 5 tries), not a session.
const TICKET_MIN = 10, TRIES = 5;
const COOKIE = 'hw_2fa';
const tries = new Map();   // ticket hash -> wrong codes typed with it
function ticket(res, req, user) {
  const t = crypto.randomBytes(32).toString('hex'), now = Date.now();
  run('DELETE FROM user_tokens WHERE expires_at < ?', now);
  run('INSERT INTO user_tokens (token_hash, user_id, kind, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)', tokenHash(t), user.id, 'signin', user.email, now + TICKET_MIN * 60e3, now);
  res.append('Set-Cookie', `${COOKIE}=${t}; Path=/login; HttpOnly; SameSite=Lax; Max-Age=${TICKET_MIN * 60}${req.secure ? '; Secure' : ''}`);
}
// the person part way through signing in, from their ticket
function ticketUser(req) {
  const t = parseCookies(req.headers.cookie)[COOKIE];
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return null;
  const row = get("SELECT * FROM user_tokens WHERE token_hash = ? AND kind = 'signin' AND expires_at > ?", tokenHash(t), Date.now());
  const u = row && get('SELECT * FROM users WHERE id = ?', row.user_id);
  return u && isOn(u) ? { user: u, hash: row.token_hash } : null;
}
function endTicket(res, hash) {
  if (hash) { run('DELETE FROM user_tokens WHERE token_hash = ?', hash); tries.delete(hash); }
  res.append('Set-Cookie', `${COOKIE}=; Path=/login; HttpOnly; SameSite=Lax; Max-Age=0`);
}
// a wrong code: how many tries are left with this ticket
function wrong(hash) {
  const n = (tries.get(hash) || 0) + 1;
  tries.set(hash, n);
  if (tries.size > 5000) tries.delete(tries.keys().next().value);
  return Math.max(0, TRIES - n);
}

// The code typed at sign-in: the app's code (each works once), or a backup code (each works once).
// { ok, backup, left }
async function verify(user, input) {
  const c = String(input == null ? '' : input).trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    const step = totp.check(user.totp_secret, c, { last: user.totp_step });
    if (step == null) return { ok: false };
    // the step is saved only if no other sign-in used it or a later one first
    const r = run('UPDATE users SET totp_step = ? WHERE id = ? AND (totp_step IS NULL OR totp_step < ?)', step, user.id, step);
    return { ok: r.changes === 1 };
  }
  const left = await totp.useBackup(user.totp_backup, c);
  if (!left) return { ok: false };
  // the code is crossed off the list only if the list is still the one it was checked against
  const r = run('UPDATE users SET totp_backup = ? WHERE id = ? AND totp_backup = ?', left, user.id, user.totp_backup);
  return r.changes === 1 ? { ok: true, backup: true, left: totp.backupsLeft(left) } : { ok: false };
}

// Too many wrong codes after the right password: the password is likely known to someone else.
function warn(user) {
  const mail = require('./mail');
  const league = getSettings().league_name || 'the league';
  mail.send({
    to: user.email, kind: 'two-step-warning', userId: user.id,
    subject: `Someone tried to sign in to your ${league} account`, heading: 'Someone had your password, but not your code',
    lines: [`Someone signed in to your ${league} office account with your password, then typed ${TRIES} wrong codes, so the sign-in was stopped.`,
      "If it wasn't you, change your password now (My Account in the league office): your two-step sign-in kept them out, but they know the password."],
    after: ['If it was you, nothing needs doing.'],
  });
}

// ---------- the setup page's QR code ----------
function setupInfo(user, secret) {
  const s = getSettings();
  const issuer = s.league_short || s.league_name || 'League office';
  const url = totp.otpauth(secret, user.email, issuer);
  let qr = null;
  try { qr = require('./qr').svg(url, { title: 'QR code for the two-step sign-in app' }); } catch { /* too long: the key is typed instead */ }
  return { qr, key: totp.grouped(secret), issuer, account: user.email };
}

// ---------- a league admin locked out ----------
// Their phone and backup codes lost, and no other admin to turn it off for them (Users & Access).
// From the server: off for that account, signed out everywhere (a lost phone may be signed in),
// and in the change history.
function offFromServer(email, how) {
  const u = email && get("SELECT id, email, name, role, totp_on FROM users WHERE lower(email) = lower(?) AND role != 'fan'", String(email).trim());
  if (!u) return { error: `No league office account has the email ${email}.` };
  if (!u.totp_on) return { user: u, already: true };
  require('./history').as({ name: how }, () => turnOff(u.id), { via: how });
  require('./auth').endSessions(u.id);
  return { user: u };
}
// The server setting TWO_STEP_OFF=<their email> does it when the site starts. It acts once: set up
// again afterwards, two-step stays on while the setting is still there (remove the setting, and it
// can be used again).
const MARK = 'two_step_off_done';
function offFromEnv(email = process.env.TWO_STEP_OFF) {
  if (!email) { run('DELETE FROM settings WHERE key = ?', MARK); return null; }
  let mark = null;
  try { mark = JSON.parse((get('SELECT value FROM settings WHERE key = ?', MARK) || {}).value); } catch { /* none */ }
  const u = get("SELECT id, totp_on, totp_at FROM users WHERE lower(email) = lower(?) AND role != 'fan'", String(email).trim());
  // set up again since the setting acted: it stays on
  if (u && u.totp_on && mark && mark.user === u.id && u.totp_at >= mark.at) return { stale: true };
  const r = offFromServer(email, 'The TWO_STEP_OFF server setting');
  if (r.user && !r.already) run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', MARK, JSON.stringify({ user: r.user.id, at: Date.now() }));
  return r;
}

module.exports = { RULES, required, isOn, status, start, pending, confirm, newBackups, turnOff, ticket, ticketUser, endTicket, wrong, verify, warn, setupInfo, offFromServer, offFromEnv, TRIES, COOKIE };

//   npm run two-step-off -- admin@example.com
if (require.main === module) {
  if (!process.argv[2]) { console.error('Give the email of the account: npm run two-step-off -- admin@example.com'); process.exit(1); }
  const r = offFromServer(process.argv[2], 'The two-step-off command');
  if (r.error) { console.error(r.error); process.exit(1); }
  console.log(r.already ? `Two-step sign-in is already off for ${r.user.email}.` : `Two-step sign-in is off for ${r.user.email}, and they were signed out everywhere. They sign in with their password, and can set it up again under My Account.`);
}
