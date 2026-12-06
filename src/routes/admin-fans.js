'use strict';
// League office: fan accounts (find one, send a password link, confirm or remove it), the site's
// email (whether a mail service is set up, what was sent, and the outbox when it isn't), and alerts.
const express = require('express');
const { all, get, run, quiet } = require('../db');
const { requireRole } = require('../lib/auth');
const { getSettings, setSettings } = require('../lib/settings');
const acct = require('../lib/accounts');
const mail = require('../lib/mail');
const notify = require('../lib/notify');
const { back, str, notFound } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
router.use(['/fans', '/email', '/alerts'], adminOnly);

const PER = 50;
// a LIKE pattern for text typed in a search box: % and _ match themselves
const like = q => `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;

router.get('/fans', (req, res) => {
  const q = str(req.query.q).slice(0, 100);
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const where = q ? "u.role = 'fan' AND (u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\')" : "u.role = 'fan'";
  const p = q ? [like(q), like(q)] : [];
  const total = get(`SELECT COUNT(*) AS n FROM users u WHERE ${where}`, ...p).n;
  const rows = all(`SELECT u.id, u.email, u.name, u.email_verified, u.created_at, u.last_login_at,
      (SELECT group_concat(t.abbr, ' ') FROM user_follows f JOIN teams t ON t.id = f.team_id WHERE f.user_id = u.id) AS teams
    FROM users u WHERE ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, ...p, PER, (page - 1) * PER);
  const totals = get(`SELECT COUNT(*) AS n, COALESCE(SUM(email_verified), 0) AS verified,
    COALESCE(SUM(created_at >= datetime('now', '-7 days')), 0) AS week FROM users WHERE role = 'fan'`);
  const byTeam = all(`SELECT t.id, t.city, t.name, t.abbr, t.logo_url, t.slug, t.primary_color, COUNT(*) AS n
    FROM user_follows f JOIN teams t ON t.id = f.team_id JOIN users u ON u.id = f.user_id WHERE u.role = 'fan'
    GROUP BY t.id ORDER BY n DESC, t.city`);
  res.render('admin/fans', { title: 'Fan Accounts', q, page, total, rows, per: PER, totals, byTeam });
});

function fan(id) {
  const u = get("SELECT id, email, name, role, email_verified FROM users WHERE id = ? AND role = 'fan'", Number(id));
  if (!u) throw notFound();
  return u;
}
const backTo = req => `/admin/fans${req.body.q ? '?q=' + encodeURIComponent(str(req.body.q)) : ''}`;

router.post('/fans/:id/reset', (req, res) => {
  const u = fan(req.params.id);
  acct.sendReset(u, req);
  back(res, backTo(req), mail.configured() ? `A password link is on its way to ${u.email}.` : `No mail service is set up: the password link for ${u.email} is in the outbox (Email).`);
});
router.post('/fans/:id/verify', (req, res) => {
  const u = fan(req.params.id);
  acct.markVerified(u.id);
  back(res, backTo(req), `${u.email} is marked as confirmed.`);
});
router.post('/fans/:id/delete', async (req, res) => {
  const u = fan(req.params.id);
  // their monthly pass stops first, so they aren't charged again for an account that's gone
  try {
    await require('../lib/passes').endSubscriptions(u.id);
  } catch (e) {
    return back(res, backTo(req), `The account for ${u.email} wasn't deleted: its monthly pass couldn't be stopped at Stripe (${e.message}). Try again in a few minutes.`, true);
  }
  run('DELETE FROM users WHERE id = ?', u.id);
  back(res, backTo(req), `The account for ${u.email} was deleted.`);
});

// ---------- email ----------
router.get('/email', (req, res) => {
  res.render('admin/email', {
    title: 'Email', configured: mail.configured(), hasFrom: !!process.env.MAIL_FROM, from: mail.fromLine(), origin: mail.linkOrigin(req),
    counts: mail.counts(), rows: mail.recent(100),
  });
});
router.post('/email/test', (req, res) => {
  const s = getSettings();
  mail.send({
    to: req.user.email, kind: 'test', userId: req.user.id,
    subject: `Test email from ${s.league_name}`, heading: 'Your website can send email',
    lines: [`This test came from the ${s.league_name} website.`, `Links in its emails start with ${mail.linkOrigin(req)}.`],
  });
  back(res, '/admin/email', mail.configured()
    ? `Sending a test email to ${req.user.email}. Reload this page in a few seconds to see whether it went out, then check that inbox (and its spam folder).`
    : 'No mail service is set up, so the test email is in the outbox below.');
});
router.post('/email/clear', (req, res) => {
  const n = quiet(() => run("DELETE FROM email_log WHERE status = 'outbox'")).changes;
  back(res, '/admin/email', `${n} email${n === 1 ? '' : 's'} removed from the outbox.`);
});

// ---------- alerts ----------
router.get('/alerts', (req, res) => {
  const readers = notify.digestReaders();
  res.render('admin/alerts', {
    title: 'Alerts', o: notify.overview(), mine: notify.devices(req.user.id),
    digest: {
      managers: readers.filter(u => u.role === 'team').length,
      getting: readers.filter(u => notify.prefs(u.alerts).email.digest && notify.deliverable(u.email)).length,
      off: readers.filter(u => !notify.prefs(u.alerts).email.digest).length,
      last: get("SELECT * FROM alerts_sent WHERE kind = 'digest' ORDER BY created_at DESC LIMIT 1") || null,
    },
  });
});

// ---------- the daily report to team managers ----------
const digest = require('../lib/digest');
const st = require('../lib/stats');
const fmt = require('../lib/format');
router.post('/alerts/daily-report', (req, res) => {
  const h = Number.parseInt(req.body.digest_hour, 10);
  setSettings({ digest_on: req.body.digest_on === '1' ? '1' : '0', digest_hour: Number.isInteger(h) && h >= 5 && h <= 12 ? String(h) : '7', digest_admins: req.body.digest_admins === '1' ? '1' : '0' });
  back(res, '/admin/alerts#daily-report', req.body.digest_on === '1' ? 'Saved. Team managers get the daily report on days with something in it.' : 'Saved. The daily report is off.');
});
// The report as one team's managers (or the league) get it: ?team=ID, or the league's own
function reportFor(req) {
  const s = getSettings();
  const t = st.teamsMap().map.get(Number(req.query.team || (req.body && req.body.team))) || null;
  const viewer = t ? { role: 'team', team_id: t.id } : { role: 'admin', id: req.user.id };
  const date = fmt.todayISO(s.timezone);
  return { t, date, r: digest.build(viewer, date), s };
}
router.get('/alerts/daily-report', (req, res) => {
  const { t, r } = reportFor(req);
  res.render('admin/daily-report', { title: 'Daily report', team: t, r, teams: st.teamsMap().rows.filter(x => x.active) });
});
// the email itself, shown in the preview page's frame: nothing in it runs
router.get('/alerts/daily-report/email', (req, res) => {
  const { r } = reportFor(req);
  const { html } = mail.compose({ heading: r.heading, lines: r.lines, sections: r.sections, button: { label: 'Open the league office', url: `${mail.linkOrigin(req)}/admin` } });
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self' data: https:; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox");
  res.type('html').send(html);
});
router.post('/alerts/daily-report/copy', (req, res) => {
  const { t, r } = reportFor(req);
  const back2 = `/admin/alerts/daily-report${t ? `?team=${t.id}` : ''}`;
  if (r.empty) return back(res, back2, 'There is nothing in today\'s report, so there is nothing to send.', true);
  mail.send({ ...notify.digestEmail(req.user, r), to: req.user.email, subject: `${r.subject}${t ? ` (as the ${t.name} get it)` : ''}` });
  back(res, back2, mail.configured() ? `Sending a copy to ${req.user.email}.` : 'No mail service is set up, so the copy is in the outbox (Email).');
});
router.post('/alerts', (req, res) => {
  const h = Number.parseInt(req.body.alerts_gameday_hour, 10);
  setSettings({ alerts_on: req.body.alerts_on === '1' ? '1' : '0', alerts_gameday_hour: Number.isInteger(h) && h >= 0 && h <= 20 ? String(h) : '9' });
  back(res, '/admin/alerts', req.body.alerts_on === '1' ? 'Saved. Fans get game alerts.' : 'Saved. Game alerts are off: fans get none until you turn them back on.');
});
router.post('/alerts/test', async (req, res) => {
  const r = await notify.test(req.user.id);
  if (!r.devices) return back(res, '/admin/alerts', 'Turn alerts on for one of your devices first (My account).', true);
  back(res, '/admin/alerts', r.delivered ? `A test alert is on its way to ${r.delivered === 1 ? 'your device' : `${r.delivered} devices`}.` : "The test alert couldn't be sent. Try again in a few minutes.", !r.delivered);
});

module.exports = router;
