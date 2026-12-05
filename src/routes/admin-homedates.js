'use strict';
// Admin: each team's home dates for the season. The league office sees every team; a team manager
// enters their own team's dates. The schedule generator picks an opponent for every home date.
const express = require('express');
const { get } = require('../db');
const { requireRole } = require('../lib/auth');
const { currentSeason } = require('../lib/settings');
const st = require('../lib/stats');
const hd = require('../lib/homedates');
const schedule = require('../lib/schedule');
const { back, str, attempt, csvUpload, forbid } = require('./admin-util');

const router = express.Router();
const managers = requireRole('admin', 'team');

function seasonOf(req) {
  const id = Number(req.query.season || (req.body && req.body.season));
  return (id && get('SELECT * FROM seasons WHERE id = ?', id)) || currentSeason();
}
// The team being edited: a team manager only ever gets their own.
function teamOf(req) {
  if (req.user.role === 'team') return req.user.team_id;
  return Number(req.query.team || (req.body && req.body.team)) || null;
}
const urlFor = (season, team) => `/admin/schedule/home-dates?season=${season ? season.id : ''}${team ? '&team=' + team : ''}`;

router.get('/schedule/home-dates', managers, (req, res) => {
  const season = seasonOf(req);
  if (!season) return res.render('admin/home-dates', { title: 'Home Dates', hseason: null, team: null });
  const teamId = teamOf(req);
  const matchups = hd.getMatchups();
  const sum = hd.summary(season.id, matchups);
  const team = teamId ? st.teamsMap().map.get(teamId) : null;
  if (teamId && !team) throw forbid('Unknown team');
  let crowded = [];
  if (!team) {
    // days when more than half the teams have home ice: not every home date can be used
    const active = sum.length;
    const byDay = new Map();
    for (const r of hd.list(season.id)) if (r.team && r.team.active) byDay.set(r.date, [...(byDay.get(r.date) || []), r.team]);
    crowded = [...byDay].filter(([, ts]) => ts.length > Math.floor(active / 2)).map(([date, ts]) => ({ date, teams: ts, most: Math.floor(active / 2) }));
  }
  res.render('admin/home-dates', {
    title: team ? `Home Dates · ${team.city} ${team.name}` : 'Home Dates', hseason: season, team, matchups, sum, crowded,
    mine: team ? sum.find(x => x.team.id === team.id) : null,
    rows: team ? hd.list(season.id, team.id) : [],
    splitText: schedule.splitText,
  });
});

router.post('/schedule/home-dates/add', managers, (req, res) => {
  const season = seasonOf(req), teamId = teamOf(req), b = req.body;
  const url = urlFor(season, teamId);
  attempt(res, url, () => {
    const time = hd.parseTime(b.time);
    let rows, errors = [];
    if (b.how === 'weekly') rows = hd.weekly({ weekday: b.weekday, from: str(b.from), to: str(b.to), time, skip: b.skip });
    else ({ rows, errors } = hd.parseList(b.dates, time));
    if (!rows.length) return back(res, url, errors.length ? `Couldn't read: ${errors.slice(0, 5).join(', ')}` : 'Enter at least one date.', true);
    const r = hd.add(season.id, teamId, rows, { venue: b.venue });
    const parts = [`${r.added} home date${r.added === 1 ? '' : 's'} added`];
    if (r.existing) parts.push(`${r.existing} already on the list`);
    if (errors.length) parts.push(`couldn't read: ${errors.slice(0, 5).join(', ')}`);
    back(res, url, parts.join('; '), r.added === 0 && errors.length > 0);
  });
});

router.post('/schedule/home-dates/save', managers, (req, res) => {
  const season = seasonOf(req), teamId = teamOf(req), b = req.body;
  const url = urlFor(season, teamId);
  attempt(res, url, () => {
    const rows = [];
    for (const k of Object.keys(b)) {
      const m = k.match(/^d_(\d+)_date$/);
      if (!m) continue;
      const id = m[1];
      rows.push({ id, date: b[`d_${id}_date`], time: b[`d_${id}_time`], venue: b[`d_${id}_venue`], opponent_id: Number(b[`d_${id}_opp`]) || null, notes: b[`d_${id}_notes`] });
    }
    const n = hd.saveRows(season.id, teamId, rows);
    back(res, url, `${n} home date${n === 1 ? '' : 's'} saved`);
  });
});

router.post('/schedule/home-dates/:id/delete', managers, (req, res) => {
  const season = seasonOf(req), teamId = teamOf(req);
  const n = hd.remove(req.params.id, teamId);
  back(res, urlFor(season, teamId), n ? 'Home date deleted' : 'That home date was already gone', !n);
});

router.post('/schedule/home-dates/clear', managers, (req, res) => {
  const season = seasonOf(req), teamId = teamOf(req);
  if (!teamId) return back(res, urlFor(season), 'Choose a team', true);
  const n = hd.clear(season.id, teamId);
  back(res, urlFor(season, teamId), `${n} home date${n === 1 ? '' : 's'} deleted`);
});

router.post('/schedule/home-dates/import', managers, csvUpload.single('file'), (req, res) => {
  const season = seasonOf(req);
  const own = req.user.role === 'team' ? req.user.team_id : null;
  const url = urlFor(season, own || Number(req.query.team) || null);
  const text = req.file ? req.file.buffer.toString('utf8') : str(req.body.csv);
  if (!text) return back(res, url, 'Choose a CSV file or paste the rows.', true);
  const r = hd.importCsv(season.id, text, own);
  back(res, url, `Imported: ${r.added} added, ${r.updated} updated${r.errors.length ? `; skipped rows ${r.errors.slice(0, 10).join(', ')}` : ''}`, r.added + r.updated === 0);
});

router.get('/schedule/home-dates.csv', managers, (req, res) => {
  const season = seasonOf(req);
  const teamId = teamOf(req);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="home-dates-${season ? season.name.replace(/[^\w-]+/g, '-') : 'season'}.csv"`);
  res.send(season ? hd.exportCsv(season.id, teamId) : '');
});

module.exports = router;
