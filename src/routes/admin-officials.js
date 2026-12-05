'use strict';
// Admin: the league's officials, the crew for each game, the signed game sheet, and the incident
// reports officials send. All of it is the league office's (admins): officials' contact details
// and reports aren't for teams.
const express = require('express');
const { all, tx } = require('../db');
const { requireRole } = require('../lib/auth');
const { getSettings, currentSeason } = require('../lib/settings');
const off = require('../lib/officials');
const games = require('../lib/games');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const { back, str, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
const bad = msg => { const e = new Error(msg); e.status = 400; return e; };

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------
router.get('/officials', adminOnly, (req, res) => {
  const season = currentSeason();
  res.render('admin/officials', {
    title: 'Officials', officials: off.list({ seasonId: season && season.id }), ROLES: off.ROLES,
    awaiting: off.awaitingSignoff({ days: 14 }).map(g => ({ ...g, sheet: off.sheet(g) })), openReports: off.openCount(),
  });
});

router.post('/officials', adminOnly, (req, res) => {
  attempt(res, '/admin/officials#add', () => {
    const o = off.getOfficial(off.create(req.body));
    back(res, '/admin/officials', `${o.name} added`);
  });
});

// ---------------------------------------------------------------------------
// Crews for many games at once
// ---------------------------------------------------------------------------
const DAYS = [7, 14, 28];
function range(q) {
  const t = fmt.todayISO(getSettings().timezone);
  const from = /^\d{4}-\d{2}-\d{2}$/.test(str(q.from)) ? str(q.from) : t;
  const days = DAYS.includes(Number(q.days)) ? Number(q.days) : 14;
  return { from, days, to: fmt.addDays(from, days - 1) };
}

// Every game in the range (all of each day's games, so two games an official works the same day
// are both on the page), with its crew as places to fill
function assignRows({ from, to }) {
  const list = st.decorateGames(all(`SELECT * FROM games WHERE date BETWEEN ? AND ? AND status != 'cancelled' AND auto_cancelled = 0
    ORDER BY date, time, id LIMIT 300`, from, to));
  const cs = off.crews(list.map(g => g.id));
  return list.map(g => ({ ...g, crew: cs.get(g.id), places: off.places(cs.get(g.id)) }));
}

function renderAssign(res, r, rows, extra = {}) {
  const season = currentSeason();
  const crewIds = new Set(rows.flatMap(x => x.crew.map(o => o.id)));
  res.render('admin/officials-assign', {
    title: 'Assign Crews', ...r, DAYS, rows, clash: off.clashes(rows), suggested: new Set(), ROLES: off.ROLES, PLACES: off.PLACES,
    // the active officials, and inactive ones still on a crew shown here
    officials: off.list({ seasonId: season && season.id }).filter(o => o.active || crewIds.has(o.id)),
    ...extra,
  });
}

router.get('/officials/assign', adminOnly, (req, res) => {
  const r = range(req.query);
  renderAssign(res, r, assignRows(r));
});

// The page's places, as sent: g<game>_<role>_<place> = official id
function sentPlaces(body, rows) {
  for (const x of rows) {
    for (const role of Object.keys(off.ROLES)) {
      x.places[role] = x.places[role].map((cur, i) => {
        const v = body[`g${x.id}_${role}_${i}`];
        return v === undefined ? cur : Number(v) || null;
      });
    }
  }
  return rows;
}

router.post('/officials/assign', adminOnly, (req, res) => {
  const r = range(req.body);
  const url = `/admin/officials/assign?from=${r.from}&days=${r.days}`;
  const rows = sentPlaces(req.body, assignRows(r));
  if (req.body.action === 'suggest') {
    // fill the empty places, to check and save (nothing is saved yet)
    const season = currentSeason();
    const filled = off.suggest(rows, off.list({ activeOnly: true }), off.loads(season && season.id));
    return renderAssign(res, r, rows, {
      suggested: new Set(filled.map(f => `${f.gameId}:${f.role}:${f.slot}`)),
      msg: filled.length ? `${filled.length} place${filled.length === 1 ? '' : 's'} filled in, marked in yellow. Check them, then save.`
        : 'Nobody is free for the empty places. Add officials, or make some active again.',
    });
  }
  attempt(res, url, () => {
    let changed = 0;
    const warn = new Set();
    tx(() => {
      for (const x of rows) {
        const was = off.places(x.crew);
        if (JSON.stringify(was) === JSON.stringify(x.places)) continue;
        try {
          off.setCrew(x.id, x.places).forEach(w => warn.add(w));
        } catch (e) {
          if (e.status === 400) e.message = `${x.away.abbr} at ${x.home.abbr}, ${fmt.fmtDate(x.date, 'medium')}: ${e.message}`;
          throw e;
        }
        changed++;
      }
    });
    back(res, url, `${changed ? `Crews saved for ${changed} game${changed === 1 ? '' : 's'}` : 'No crews changed'}${warn.size ? `. Check this: ${[...warn].join('; ')}.` : ''}`);
  });
});

// ---------------------------------------------------------------------------
// One official
// ---------------------------------------------------------------------------
router.get('/officials/:id', adminOnly, (req, res) => {
  const o = off.getOfficial(req.params.id);
  const season = currentSeason();
  const list = off.gamesFor(o.id, season && season.id);
  const t = fmt.todayISO(getSettings().timezone);
  res.render('admin/official', {
    title: o.name, o, ROLES: off.ROLES,
    worked: list.filter(g => g.status === 'final' || g.status === 'live').reverse(),
    upcoming: list.filter(g => g.status !== 'final' && g.status !== 'live' && g.date >= t),
    reports: all('SELECT id FROM incident_reports WHERE official_id = ? ORDER BY created_at DESC LIMIT 50', o.id).map(x => off.getReport(x.id)),
  });
});

router.post('/officials/:id', adminOnly, (req, res) => {
  const o = off.getOfficial(req.params.id);
  const url = `/admin/officials/${o.id}`;
  attempt(res, url, () => {
    if (req.body.action === 'delete') { off.remove(o.id); return back(res, '/admin/officials', `${o.name} removed`); }
    off.edit(o.id, req.body);
    back(res, url, 'Saved');
  });
});

// ---------------------------------------------------------------------------
// A game's crew and its game sheet (cards on the game's page)
// ---------------------------------------------------------------------------
router.post('/games/:id/crew', adminOnly, (req, res) => {
  const g = games.getGame(req.params.id);
  const url = `/admin/games/${g.id}#officials`;
  attempt(res, url, () => {
    const want = {};
    for (const role of Object.keys(off.ROLES)) want[role] = Array.from({ length: 4 }, (_, i) => req.body[`${role}_${i}`]);
    const warn = off.setCrew(g.id, want);
    back(res, url, `Crew saved${warn.length ? `. Check this: ${warn.join('; ')}.` : ''}`);
  });
});

router.post('/games/:id/sheet', adminOnly, (req, res) => {
  const g = games.getGame(req.params.id);
  const url = `/admin/games/${g.id}#sheet`;
  attempt(res, url, () => {
    if (req.body.action === 'official') { off.makeOfficial(g.id, req.user); return back(res, url, 'The result is official'); }
    if (req.body.action === 'clear') { off.clearSheet(g.id); return back(res, url, 'Signatures cleared. The game sheet can be signed again in the scorekeeper console.'); }
    throw bad('Choose what to do');
  });
});

// ---------------------------------------------------------------------------
// Incident reports
// ---------------------------------------------------------------------------
// Who a report can be about, for the office's form: each team's players (the ones dressed first) and staff
function reportChoices(g) {
  const dressed = new Set(all('SELECT player_id FROM game_lineups WHERE game_id = ?', g.id).map(r => r.player_id));
  return [g.away, g.home].map(t => ({
    team: t,
    players: st.teamRoster(g.season_id, t.id).filter(p => dressed.has(p.id) || !['released', 'traded'].includes(p.status))
      .sort((a, b) => Number(dressed.has(b.id)) - Number(dressed.has(a.id)) || (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999)),
    staff: all('SELECT id, name, role FROM staff WHERE team_id = ? ORDER BY sort_order, id', t.id),
  }));
}

function reportForm(res, g, f = {}) {
  const tm = st.teamsMap().map, crew = off.crew(g.id);
  const penalties = all("SELECT * FROM game_events WHERE game_id = ? AND type = 'penalty' ORDER BY period, elapsed, id", g.id).map(e => {
    const p = e.player_id ? st.playersMap().get(e.player_id) : null;
    return { ...e, team: tm.get(e.team_id), who: p ? `${p.first_name} ${p.last_name}` : 'Bench', when: `${fmt.periodLabel(e.period, g.game_type)} ${fmt.mmss(e.elapsed)}` };
  });
  res.render('admin/report-new', {
    title: 'New Incident Report', g, f, KINDS: off.KINDS, choices: reportChoices(g), penalties, crew,
    officials: crew.length ? [] : off.list({ activeOnly: true }),
  });
}

router.get('/games/:id/report', adminOnly, (req, res) => {
  const g = st.decorateGames([games.getGame(req.params.id)])[0];
  reportForm(res, g, { event_id: Number(req.query.event) || null });
});

router.post('/games/:id/report', adminOnly, (req, res) => {
  const g = st.decorateGames([games.getGame(req.params.id)])[0];
  try {
    // about: player:<id>, staff:<id>, team:<id> or other (a name typed in)
    const [k, v] = str(req.body.about).split(':');
    const b = { ...req.body, player_id: k === 'player' ? v : null, staff_id: k === 'staff' ? v : null, team_id: k === 'team' ? v : null };
    if (k !== 'other') b.person_name = null;
    if (str(req.body.reporter_id)) { b.official_id = req.body.reporter_id; b.reporter = ''; }
    const id = off.fileReport(g.id, b, req.user);
    back(res, `/admin/reports/${id}`, 'Report saved. It is waiting in the discipline review.');
  } catch (e) {
    if (!e.status || e.status >= 500) throw e;
    res.locals.err = e.message;
    reportForm(res, g, { ...req.body, event_id: Number(req.body.event_id) || null });
  }
});

router.get('/reports/:id', adminOnly, (req, res) => {
  const r = off.getReport(req.params.id);
  const one = id => (id ? all('SELECT id, name, email FROM users WHERE id = ?', id)[0] || null : null);
  res.render('admin/report', {
    title: `Incident report: ${r.kind}`, r, game: st.decorateGames(all('SELECT * FROM games WHERE id = ?', r.game_id))[0],
    suspension: r.suspension_id ? require('../lib/suspensions').getSuspension(r.suspension_id) : null,
    sentBy: one(r.created_by), decidedBy: one(r.decided_by),
  });
});

router.post('/reports/:id', adminOnly, (req, res) => {
  const r = off.getReport(req.params.id);
  const url = `/admin/reports/${r.id}`;
  attempt(res, url, () => {
    const a = str(req.body.action);
    if (a === 'close') { off.closeReport(r.id, req.body.note, req.user); return back(res, '/admin/suspensions#review', 'Report reviewed: no suspension'); }
    if (a === 'reopen') { off.reopenReport(r.id); return back(res, url, 'The report is back in the discipline review'); }
    if (a === 'delete') { off.removeReport(r.id); return back(res, `/admin/games/${r.game_id}#reports`, 'Report deleted'); }
    throw bad('Choose what to do');
  });
});

module.exports = router;
