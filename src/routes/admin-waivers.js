'use strict';
// League office: waivers. The players on waivers (released from a protected list, fitting the
// league's waiver rule), the claims teams make for them, the league's decisions, and the rule itself.
// Team managers claim; the league approves or turns claims down, and sets the rule.
const express = require('express');
const { requireRole } = require('../lib/auth');
const waivers = require('../lib/waivers');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const { getSettings, setSettings } = require('../lib/settings');
const { notFound, back, str, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
const notScorekeeper = requireRole('admin', 'team');

const DAY = 86400000;
const HOURS = Array.from({ length: 16 }, (_, i) => i + 8);   // claims close between 8 AM and 11 PM

// what a page shows of a waiver for this person: the claims they may see, in waiver order for the league
function view(w, user) {
  const claims = waivers.claimsFor(w, user);
  const ordered = user.role === 'admin' && w.open ? waivers.ordered(w.claims) : [];
  return { ...w, myClaims: claims, ordered, others: user.role === 'admin' ? claims.filter(c => c.status !== 'pending') : [] };
}

router.get('/waivers', notScorekeeper, (req, res) => {
  waivers.process();
  const s = getSettings();
  const open = waivers.list({ statuses: ['on', 'decide'] }).map(w => view(w, req.user));
  const done = waivers.list({ statuses: ['claimed', 'cleared', 'cancelled'], since: Date.now() - 120 * DAY, limit: 80 }).map(w => view(w, req.user));
  const isAdmin = req.user.role === 'admin';
  const hol = [...waivers.holidays(s)].sort((a, b) => a[0].localeCompare(b[0]));
  const today = fmt.todayISO(s.timezone);
  res.render('admin/waivers', {
    title: 'Waivers', open, done, r: waivers.rule(s), ORDERS: waivers.ORDERS, HOURS, waiverRule: waivers.describe(waivers.rule(s)), waiverWhen: ms => waivers.when(ms, s),
    cover: isAdmin ? waivers.coverage(s) : null,
    upcoming: hol.filter(([d]) => d >= today).slice(0, 4), holidayCount: hol.length,
    nextYear: Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 10 ? 1 : 0),
    example: waivers.closesAt(Date.now(), s),
  });
});

router.get('/waivers/:id', notScorekeeper, (req, res) => {
  waivers.process();
  const w = view(waivers.getWaiver(req.params.id), req.user);
  const teams = st.teamsMap().rows.filter(t => t.active && t.id !== w.team_id);
  res.render('admin/waiver', { title: w.name, w, teams, now: Date.now() });
});

const toWaiver = id => `/admin/waivers/${Number(id) || ''}`;

// A team claims the player (the league can enter a claim for a team)
router.post('/waivers/:id/claim', notScorekeeper, (req, res) => {
  const url = toWaiver(req.params.id);
  attempt(res, url, () => {
    const teamId = req.user.role === 'admin' ? Number(req.body.team_id) : req.user.team_id;
    waivers.claim(req.params.id, teamId, req.user, { note: str(req.body.note) });
    back(res, url, req.user.role === 'admin' ? 'Claim added.' : 'Your claim is in. The league decides the claims when they close, in waiver order, and you\'ll be told how it ends.');
  });
});

router.post('/waiver-claims/:id/withdraw', notScorekeeper, (req, res) => {
  const c = waivers.getClaim(req.params.id);
  const url = toWaiver(c.waiver_id);
  attempt(res, url, () => {
    waivers.withdraw(c.id, req.user);
    back(res, url, 'The claim is withdrawn.');
  });
});

router.post('/waiver-claims/:id/decide', adminOnly, (req, res) => {
  const c = waivers.getClaim(req.params.id);
  const url = toWaiver(c.waiver_id);
  attempt(res, url, () => {
    const approve = req.body.decision === 'approve';
    if (!approve && req.body.decision !== 'reject') throw Object.assign(new Error('Approve the claim or turn it down'), { status: 400 });
    const w = waivers.decide(c.id, approve, req.user, { note: str(req.body.note) });
    const t = st.teamsMap().map.get(c.team_id);
    const team = t ? `the ${t.city} ${t.name}` : 'the team';
    if (approve) return back(res, url, `Claim approved: ${w.name}'s rights are on the ${w.list_name || 'list'} of ${team}.`);
    back(res, url, w.status === 'cleared' ? `Claim turned down. No claims were left, so ${w.name} is released.` : `The claim of ${team} is turned down.`);
  });
});

router.post('/waivers/:id/cancel', adminOnly, (req, res) => {
  const url = toWaiver(req.params.id);
  attempt(res, url, () => {
    waivers.cancel(req.params.id, req.user, { note: str(req.body.note) });
    const w = waivers.getWaiver(req.params.id);
    back(res, url, `${w.name} is off waivers, back on the ${w.team.city} ${w.team.name} ${w.list_name || 'list'}.`);
  });
});

router.post('/waivers/:id/end', adminOnly, (req, res) => {
  const url = toWaiver(req.params.id);
  attempt(res, url, () => {
    const status = waivers.endNow(req.params.id, req.user);
    const w = waivers.getWaiver(req.params.id);
    back(res, url, status === 'decide' ? `Claims for ${w.name} are closed. Decide them below.` : `Claims for ${w.name} are closed. There were none, so ${w.name} is released.`);
  });
});

// ---------- the rule (league admins) ----------
function ageField(v) {
  const t = str(v);
  if (!t) return '';
  const n = Number(t);
  if (!Number.isInteger(n) || n < 10 || n > 30) throw Object.assign(new Error('Ages go from 10 to 30 (or leave the box empty for no limit)'), { status: 400 });
  return String(n);
}
router.post('/waivers/rule', adminOnly, (req, res) => {
  attempt(res, '/admin/waivers#rule', () => {
    const b = req.body;
    const min = ageField(b.waiver_age_min), max = ageField(b.waiver_age_max);
    if (min && max && Number(min) > Number(max)) throw Object.assign(new Error('The youngest age is above the oldest'), { status: 400 });
    const days = Number(b.waiver_days);
    if (!Number.isInteger(days) || days < 1 || days > 15) throw Object.assign(new Error('Players stay on waivers for 1 to 15 business days'), { status: 400 });
    const hour = Number(b.waiver_hour);
    // the holidays: dates the office is closed, one a line; lines that aren't a date are left out
    const lines = String(b.waiver_holidays || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const kept = lines.filter(l => waivers.holidays({ waiver_holidays: l }).size);
    setSettings({
      waivers_on: b.waivers_on === '1' ? '1' : '0',
      waiver_places: String(b.waiver_places || '').replace(/\r/g, '').trim().slice(0, 2000),
      waiver_age_min: min, waiver_age_max: max,
      waiver_age_on: b.waiver_age_on === 'today' ? 'today' : 'season',
      waiver_days: String(days),
      waiver_hour: HOURS.includes(hour) ? String(hour) : '17',
      waiver_order: b.waiver_order === 'first' ? 'first' : 'standings',
      waiver_holidays: kept.sort().join('\n').slice(0, 5000),
    });
    const s = getSettings();
    const c = waivers.coverage(s);
    const skipped = lines.length - kept.length;
    const msg = s.waivers_on !== '1' ? 'Saved. Waivers are off: players released from protected lists are released at once.'
      : `Saved. The rule covers ${c.n} of the ${c.total} players on protected lists now. Players already on waivers keep the time they were given.`;
    back(res, '/admin/waivers#rule', msg + (skipped ? ` ${skipped} holiday line${skipped === 1 ? " wasn't a date (YYYY-MM-DD) and was" : "s weren't dates (YYYY-MM-DD) and were"} left out.` : ''));
  });
});

// Canada's holidays for a year, added to the list (the league removes any its office works)
router.post('/waivers/holidays', adminOnly, (req, res) => {
  const y = Number(req.body.year);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) return back(res, '/admin/waivers#rule', 'Choose a year', true);
  const before = waivers.holidays().size;
  setSettings({ waiver_holidays: waivers.addHolidays(getSettings().waiver_holidays, y) });
  const added = waivers.holidays().size - before;
  back(res, '/admin/waivers#rule', added ? `${added} holiday${added === 1 ? '' : 's'} for ${y} added. Remove any day your office is open.` : `The ${y} holidays were already on the list.`);
});

// a waiver or claim is a number ("/waivers/rule" is a form's address, not a page)
router.param('id', (req, res, next, id) => (/^\d+$/.test(id) ? next() : next(notFound())));

module.exports = router;
