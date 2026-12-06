'use strict';
// Admin: suspensions for players and staff, and the queue of serious penalties waiting for league review.
// The league enters and changes suspensions; team managers see their own team's.
const express = require('express');
const { all, get, tx } = require('../db');
const { requireRole } = require('../lib/auth');
const { currentSeason } = require('../lib/settings');
const susp = require('../lib/suspensions');
const officials = require('../lib/officials');
const st = require('../lib/stats');
const { forbid, back, str, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
const notScorekeeper = requireRole('admin', 'team');

function canSee(user, s) {
  return user.role === 'admin' || s.team_id === user.team_id || (s.currentTeam && s.currentTeam.id === user.team_id);
}

router.get('/suspensions', notScorekeeper, (req, res) => {
  const teamId = req.user.role === 'team' ? req.user.team_id : Number(req.query.team) || null;
  const rows = susp.list({ teamId });
  res.render('admin/suspensions', {
    title: 'Suspensions', teamId,
    current: rows.filter(s => s.current),
    history: rows.filter(s => !s.current).slice(0, 100),
    review: req.user.role === 'admin' ? susp.reviewQueue({ teamId }) : [],
    reports: req.user.role === 'admin' ? officials.reports({ open: true }).filter(r => !teamId || r.team_id === teamId) : [],
    teams: st.teamsMap().rows.filter(t => t.active),
  });
});

// Everything the form needs for one team: who can be suspended and which games could be the incident
function formOptions(teamId) {
  const season = currentSeason();
  const roster = season ? st.teamRoster(season.id, teamId).filter(p => p.status !== 'released') : [];
  const staff = all('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order, id', teamId);
  const gameRows = st.decorateGames(all(`SELECT * FROM games WHERE (home_team_id = ? OR away_team_id = ?) AND status IN ('final', 'live')
    ORDER BY date DESC, time DESC LIMIT 60`, teamId, teamId));
  return { roster, staff, gameRows, team: st.teamsMap().map.get(teamId) };
}

router.get('/suspensions/new', adminOnly, (req, res) => {
  const f = { kind: 'games', games: 1, public: 1 };
  let teamId = Number(req.query.team) || null;
  // started from a penalty in the review queue or on a game sheet
  const ev = req.query.event ? get("SELECT e.*, g.date FROM game_events e JOIN games g ON g.id = e.game_id WHERE e.id = ? AND e.type = 'penalty'", Number(req.query.event)) : null;
  if (ev) {
    teamId = ev.team_id;
    Object.assign(f, { game_id: ev.game_id, event_id: ev.id, infraction: ev.infraction, start_date: ev.date, person: ev.player_id ? `player:${ev.player_id}` : '' });
  } else if (req.query.game) {
    f.game_id = Number(req.query.game);
  }
  // started from an official's incident report
  const report = req.query.report ? officials.getReport(req.query.report) : null;
  if (report) {
    teamId = report.team_id || teamId;
    Object.assign(f, {
      report_id: report.id, game_id: report.game_id, start_date: report.date, event_id: report.event_id || undefined,
      infraction: report.penalty ? report.penalty.infraction : report.kind,
      person: report.player_id ? `player:${report.player_id}` : report.staff_id ? `staff:${report.staff_id}` : '',
    });
  }
  if (req.query.player) {
    const pid = Number(req.query.player);
    f.person = `player:${pid}`;
    if (!teamId) {
      const season = currentSeason();
      const r = season && get("SELECT team_id FROM roster WHERE player_id = ? AND season_id = ? AND status NOT IN ('released', 'traded')", pid, season.id);
      if (r) teamId = r.team_id;
    }
  }
  if (req.query.staff) f.person = `staff:${Number(req.query.staff)}`;
  const team = teamId ? st.teamsMap().map.get(teamId) : null;
  res.render('admin/suspension-new', {
    title: 'New Suspension', f, ev, report, teams: st.teamsMap().rows.filter(t => t.active), REASONS: susp.REASONS,
    ...(team ? formOptions(team.id) : { team: null }),
  });
});

router.post('/suspensions', adminOnly, (req, res) => {
  const url = `/admin/suspensions/new?team=${Number(req.body.team_id) || ''}${req.body.report_id ? `&report=${Number(req.body.report_id)}`
    : req.body.event_id ? `&event=${Number(req.body.event_id)}` : ''}`;
  attempt(res, url, () => {
    const report = req.body.report_id ? officials.getReport(req.body.report_id) : null;
    const id = tx(() => {
      const sid = susp.create(req.body, req.user);
      if (report) officials.linkSuspension(report.id, sid, req.user);   // the report is dealt with
      return sid;
    });
    const s = susp.getSuspension(id);
    back(res, `/admin/suspensions/${id}`, `${s.person_name} suspended (${s.lengthText.toLowerCase()}). It now shows on the profile, rosters and game sheets.`);
  });
});

router.post('/penalties/:eid/review', adminOnly, (req, res) => {
  attempt(res, '/admin/suspensions', () => {
    susp.dismissReview(req.params.eid, req.user, req.body.note);
    back(res, '/admin/suspensions', 'Penalty reviewed: no suspension');
  });
});

router.get('/suspensions/:id', notScorekeeper, (req, res) => {
  const s = susp.getSuspension(req.params.id);
  if (!canSee(req.user, s)) throw forbid();
  const f = {
    ...s, person: s.player_id ? `player:${s.player_id}` : s.staff_id ? `staff:${s.staff_id}` : 'other',
  };
  const incident = s.game_id ? st.decorateGames(all('SELECT * FROM games WHERE id = ?', s.game_id))[0] : null;
  const covered = st.decorateGames(s.covered.map(g => get('SELECT * FROM games WHERE id = ?', g.id)).filter(Boolean))
    .map((g, i) => ({ ...g, nth: s.covered[i].nth, servingTeam: st.teamsMap().map.get(s.covered[i].team_id) }));
  res.render('admin/suspension', {
    title: `Suspension: ${s.person_name}`, s, f, incident, covered, REASONS: susp.REASONS,
    teams: st.teamsMap().rows.filter(t => t.active),
    ...(req.user.role === 'admin' ? formOptions(s.team_id) : {}),
    created: s.created_by ? get('SELECT name, email FROM users WHERE id = ?', s.created_by) : null,
    changeLog: req.user.role === 'admin' ? require('../lib/history').list({ suspension: s.id }, 5) : null,
  });
});

router.post('/suspensions/:id', adminOnly, (req, res) => {
  const s = susp.getSuspension(req.params.id);
  const url = `/admin/suspensions/${s.id}`;
  const a = str(req.body.action);
  attempt(res, url, () => {
    if (a === 'lift') { susp.lift(s.id, req.body.end_note); return back(res, url, `${s.person_name} has been reinstated`); }
    if (a === 'rescind') { susp.rescind(s.id, req.body.end_note); return back(res, url, 'Suspension rescinded. It no longer shows on the website.'); }
    if (a === 'reinstate') { susp.reinstate(s.id); return back(res, url, 'Suspension is in effect again'); }
    if (a === 'delete') { susp.remove(s.id); return back(res, '/admin/suspensions', 'Suspension deleted'); }
    susp.edit(s.id, req.body);
    back(res, url, 'Suspension saved');
  });
});

// For the dashboard and side menu
// review: penalties and officials' reports waiting for the league
function counts(user) {
  if (user.role === 'admin') {
    const penalties = susp.reviewQueue().length, reports = officials.openCount();
    return { review: penalties + reports, penalties, reports, current: susp.list({ states: ['active', 'upcoming'] }).length };
  }
  if (user.role === 'team') return { review: 0, penalties: 0, reports: 0, current: susp.list({ teamId: user.team_id, states: ['active', 'upcoming'] }).length };
  return { review: 0, penalties: 0, reports: 0, current: 0 };
}

module.exports = router;
module.exports.counts = counts;
