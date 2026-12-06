'use strict';
// Fan accounts on the public site: create an account, confirm the email address, forgotten
// passwords, and the account page (name, email, password, followed teams, deleting the account).
// Signing in and out is in routes/auth.js.
const express = require('express');
const { get, all, run, update } = require('../db');
const auth = require('../lib/auth');
const acct = require('../lib/accounts');
const st = require('../lib/stats');
const { back, str } = require('./admin-util');
const { safeNext } = require('./auth');
const passes = require('../lib/passes');
const video = require('../lib/video');
const notify = require('../lib/notify');
const history = require('../lib/history');
const twostep = require('../lib/twostep');

const router = express.Router();

// personal pages: never kept by a browser or proxy, never listed by search engines
router.use(['/signup', '/forgot', '/reset', '/account'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.locals.noindex = true;
  next();
});

const notice = (res, code, title, lines, button) => res.status(code).render('public/notice', { title, lines, button });
const expired = (res, kind) => notice(res, 400, 'This link has expired', kind === 'reset'
  ? ['Password links work once, for one hour, and only the newest one works. Ask for a new one below.']
  : ['Email links work for 3 days, and only the newest one works. Sign in and ask for a new one from your account page.'],
  kind === 'reset' ? { label: 'Send me a new link', url: '/forgot' } : { label: 'Go to my account', url: '/account' });
const activeTeams = () => st.teamsMap().rows.filter(t => t.active).sort((a, b) => a.city.localeCompare(b.city) || a.name.localeCompare(b.name));

// ---------- create an account ----------
router.get('/signup', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next, auth.homeFor(req.user)));
  res.render('public/signup', { title: 'Create your account', next: safeNext(req.query.next, ''), f: {}, error: '', teams: activeTeams() });
});

router.post('/signup', async (req, res) => {
  const f = { name: str(req.body.name).slice(0, 80), email: acct.normEmail(req.body.email), team_id: Number(req.body.team_id) || null };
  const next = safeNext(req.body.next, '');
  const again = (error, code = 400) => res.status(code).render('public/signup', { title: 'Create your account', next, f, error, teams: activeTeams() });
  // a form filled in by a program (it fills the field people can't see): nothing happens
  if (str(req.body.website)) return notice(res, 200, 'Check your email', ['We sent you a link to confirm your address.']);
  if (!acct.validEmail(f.email)) return again('Enter a valid email address.');
  const bad = acct.passwordProblem(req.body.password, f.email);
  if (bad) return again(bad);
  if (!acct.limits.signup.take(req.ip)) return again('Too many new accounts from your connection. Try again in an hour.', 429);
  if (get('SELECT 1 FROM users WHERE lower(email) = ?', f.email)) {
    return again('That email already has an account. Sign in, or choose "Forgot your password?" to set a new one.', 409);
  }
  const u = await acct.createFan({ email: f.email, name: f.name, password: req.body.password });
  if (!u) return again('That email already has an account. Sign in, or choose "Forgot your password?" to set a new one.', 409);
  if (f.team_id) acct.setFollows(u.id, [f.team_id]);
  acct.limits.emailTo.take('verify:' + u.email);
  acct.sendVerify(u, req);
  auth.createSession(res, req, u.id);
  back(res, next || '/account', `Welcome! We sent a link to ${u.email}: open it to confirm your email address.`);
});

// ---------- forgotten password ----------
router.get('/forgot', (req, res) => {
  res.render('public/forgot', { title: 'Forgot your password?', email: acct.normEmail(req.query.email || (req.user && req.user.email) || ''), error: '' });
});
router.post('/forgot', (req, res) => {
  const email = acct.normEmail(req.body.email);
  if (!acct.validEmail(email)) return res.status(400).render('public/forgot', { title: 'Forgot your password?', email, error: 'Enter the email address you use to sign in.' });
  // the same answer whether or not the address has an account, so the page can't be used to find out
  if (acct.limits.emailIp.take(req.ip) && acct.limits.emailTo.take('reset:' + email)) {
    const u = get('SELECT id, email, name, role FROM users WHERE lower(email) = ?', email);
    if (u) acct.sendReset(u, req);
  }
  notice(res, 200, 'Check your email', [`If ${email} has an account, we've sent it a link to choose a new password. The link works for one hour.`,
    "Nothing there? Check your spam or junk folder. You can ask for another link in a few minutes."]);
});

router.get('/reset', (req, res) => {
  const token = str(req.query.token);
  const u = acct.tokenUser(token, 'reset');
  if (!u) return expired(res, 'reset');
  res.render('public/reset', { title: 'Choose a new password', token, email: u.email, error: '' });
});
router.post('/reset', async (req, res) => {
  const token = str(req.body.token);
  const u = acct.tokenUser(token, 'reset');
  if (!u) return expired(res, 'reset');
  const bad = acct.passwordProblem(req.body.password, u.email);
  if (bad) return res.status(400).render('public/reset', { title: 'Choose a new password', token, email: u.email, error: bad });
  if (!acct.useToken(token, 'reset')) return expired(res, 'reset');
  // an office account's new password is in its change history, as theirs
  await history.as(u, () => acct.setPassword(u.id, req.body.password), { via: 'POST /reset' });
  // the link came to their inbox, so the address is theirs; everywhere else signed in is signed out
  acct.markVerified(u.id);
  auth.endSessions(u.id);
  // with two-step sign-in, the emailed link is one step: they sign in with the new password and a code
  const full = get('SELECT * FROM users WHERE id = ?', u.id);
  if (twostep.isOn(full)) return back(res, `/login?next=${encodeURIComponent(auth.homeFor(u))}`, 'Your new password is set. Sign in with it and a code from your app.');
  auth.clearFailedLogins({ body: { email: u.email } });
  auth.createSession(res, req, u.id);
  back(res, auth.homeFor(u), 'Your new password is set, and you are signed in.');
});

// ---------- confirming the email address ----------
router.get('/account/verify', (req, res) => {
  const u = acct.tokenUser(str(req.query.token), 'verify');
  if (!u) {
    if (req.user && req.user.email_verified) return back(res, '/account', 'Your email address is already confirmed.');
    return expired(res, 'verify');
  }
  acct.markVerified(u.id);
  if (req.user && req.user.id === u.id) return back(res, '/account', 'Thanks! Your email address is confirmed.');
  notice(res, 200, 'Email address confirmed', [`Thanks! ${u.email} is confirmed.`], { label: 'Sign in', url: '/login?next=/account' });
});

// ---------- the account page ----------
router.use('/account', auth.requireLogin);

router.get('/account', (req, res) => {
  const me = get('SELECT id, email, name, role, team_id, email_verified, created_at FROM users WHERE id = ?', req.user.id);
  const teams = activeTeams(), following = new Set(acct.follows(me.id));
  // each followed team's last result, live game and next game this season
  const cur = res.locals.currentSeasonId, today = res.locals.today;
  const mine = teams.filter(t => following.has(t.id)).map(t => {
    const gs = cur ? st.scheduleFor(cur, { teamId: t.id }) : [];
    const last = [...gs].reverse().find(g => g.status === 'final');
    const next = gs.find(g => g.status === 'scheduled' && g.date >= today);
    return { team: t, games: [last, ...gs.filter(g => g.status === 'live'), next].filter(Boolean) };
  });
  // video passes: the ones in use, and the last few that ended
  const now = Date.now();
  const myPasses = all('SELECT * FROM passes WHERE user_id = ? ORDER BY id DESC LIMIT 30', me.id).map(p => ({ ...p, d: passes.describe(p, now) }))
    .filter((p, i) => p.d.live || p.status === 'pending' || p.status === 'past_due' || i < 5);
  const paid = video.access() === 'paid';
  res.render('public/account', {
    title: 'My account', me, teams, following, mine, myPasses, passesOn: paid, al: notify.forAccount(me.id),
    billing: passes.configured() && String(get('SELECT stripe_customer FROM users WHERE id = ?', me.id).stripe_customer || '').startsWith(passes.mode() + ':'),
    needPass: paid && !auth.isStaff(me) && !passes.coversAll(passes.entitlements(me.id)) && passes.onSale(),
  });
});

router.post('/account/verify/resend', (req, res) => {
  const u = get('SELECT id, email, name, email_verified FROM users WHERE id = ?', req.user.id);
  if (u.email_verified) return back(res, '/account', 'Your email address is already confirmed.');
  if (!acct.limits.emailIp.take(req.ip) || !acct.limits.emailTo.take('verify:' + u.email)) {
    return back(res, '/account', "We've sent several links in the last hour. Check your spam folder, or try again later.", true);
  }
  acct.sendVerify(u, req);
  back(res, '/account', `We sent a new link to ${u.email}.`);
});

// Changes that could lock the owner out (email, password, deleting) need the current password.
// Tries are limited, so a borrowed signed-in browser can't be used to guess it.
async function confirmPassword(req, u) {
  if (!acct.limits.confirm.take('u' + u.id)) return 'Too many tries. Wait 15 minutes, then try again.';
  return (await auth.checkPassword(String(req.body.current || ''), u.password_hash)) ? null : 'Your current password is not right.';
}

router.post('/account/profile', async (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  const name = str(req.body.name).slice(0, 80) || null;
  const email = acct.normEmail(req.body.email || u.email);
  if (email === u.email.toLowerCase()) {
    update('users', u.id, { name });
    return back(res, '/account', 'Saved');
  }
  if (!acct.validEmail(email)) return back(res, '/account', 'Enter a valid email address.', true);
  const wrong = await confirmPassword(req, u);
  if (wrong) return back(res, '/account', `Your email address wasn't changed. ${wrong}`, true);
  if (get('SELECT 1 FROM users WHERE lower(email) = ? AND id != ?', email, u.id)) return back(res, '/account', 'That email address already has an account.', true);
  update('users', u.id, { name, email, email_verified: 0 });
  acct.clearTokens(u.id);
  const now = { ...u, name, email };
  acct.sendEmailChanged(u.email, now);
  acct.sendVerify(now, req);
  back(res, '/account', `Saved. We sent a link to ${email}: open it to confirm your new address.`);
});

router.post('/account/password', async (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  const wrong = await confirmPassword(req, u);
  if (wrong) return back(res, '/account', `Your password wasn't changed. ${wrong}`, true);
  const bad = acct.passwordProblem(req.body.password, u.email);
  if (bad) return back(res, '/account', bad, true);
  await acct.setPassword(u.id, req.body.password);
  auth.endSessions(u.id, req);   // other devices signed in with the old password are signed out
  acct.sendPasswordChanged(u);
  back(res, '/account', 'Password changed. Other devices were signed out.');
});

router.post('/account/teams', (req, res) => {
  const ids = acct.setFollows(req.user.id, req.body.team);
  back(res, '/account', ids.length ? `You follow ${ids.length} team${ids.length === 1 ? '' : 's'}.` : "You don't follow any teams.");
});

router.post('/account/delete', async (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (auth.isStaff(u)) return back(res, '/account', 'League staff accounts are removed by the league office.', true);
  const wrong = await confirmPassword(req, u);
  if (wrong) return back(res, '/account', `Your account wasn't deleted. ${wrong}`, true);
  // a monthly pass stops first, so the fan isn't charged again for an account that's gone
  try {
    await passes.endSubscriptions(u.id);
  } catch (e) {
    console.error('[account] delete: monthly pass:', e.message);
    return back(res, '/account', "Your account wasn't deleted: we couldn't stop your monthly pass at the payment service. Try again in a few minutes.", true);
  }
  run('DELETE FROM users WHERE id = ?', u.id);
  auth.destroySession(req, res);
  back(res, '/', 'Your account was deleted.');
});

module.exports = router;
