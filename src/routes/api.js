'use strict';
// Public JSON API (CORS-enabled) so team websites hosted anywhere can pull league data,
// plus the Server-Sent Events stream that powers live scoring.
const express = require('express');
const { all, get } = require('../db');
const st = require('../lib/stats');
const live = require('../lib/live');
const fmt = require('../lib/format');
const { getSettings, currentSeason, allSeasons } = require('../lib/settings');
const { teamLogoUrl, leagueLogoUrl } = require('../lib/logo');

const router = express.Router();

router.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function ids(str) {
  return new Set(String(str || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 200));
}

// ---- live ----
router.get('/live', (req, res) => {
  const topics = new Set([...ids(req.query.draft)].map(id => `draft:${id}`));
  live.subscribe(req, res, ids(req.query.games), topics);
});
router.get('/live/state', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json([...ids(req.query.ids)].map(id => live.gameState(id)).filter(Boolean));
});

// ---- v1 ----
const v1 = express.Router();
router.use('/v1', v1);

function seasonOf(req) {
  if (req.query.season) {
    const s = get('SELECT * FROM seasons WHERE id = ?', Number(req.query.season));
    if (s) return s;
  }
  return currentSeason();
}
const abs = (req, url) => (url && url.startsWith('/') ? `${req.protocol}://${req.get('host')}${url}` : url);
// players' birthdates stay private: the public pages and the API show the year
const birthYear = p => (p.birthdate ? Number(p.birthdate.slice(0, 4)) : null);
function team(req, t) {
  if (!t) return null;
  return {
    id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, division: t.division_name || null, conference: t.conference || null,
    colors: { primary: t.primary_color, secondary: t.secondary_color }, logo: abs(req, teamLogoUrl(t)),
    arena: t.arena, arena_address: t.arena_address, website: t.custom_domain ? `https://${t.custom_domain}` : abs(req, `/sites/${t.slug}`),
  };
}
function game(req, g) {
  return {
    id: g.id, season_id: g.season_id, type: g.game_type, number: g.game_number, series: g.series_label, date: g.date, time: g.time,
    status: g.status, status_text: fmt.statusText(g), final_type: g.final_type, venue: g.venue,
    stream_url: g.stream_url || (['scheduled', 'live'].includes(g.status) && g.home && g.home.stream_url) || null,
    home: { ...team(req, g.home), score: g.home_score }, away: { ...team(req, g.away), score: g.away_score },
    url: abs(req, `/games/${g.id}`),
  };
}

v1.get('/', (req, res) => {
  res.json({
    endpoints: ['/api/v1/league', '/api/v1/teams', '/api/v1/teams/:slug', '/api/v1/standings', '/api/v1/schedule', '/api/v1/scoreboard',
      '/api/v1/games/:id', '/api/v1/stats/skaters', '/api/v1/stats/goalies', '/api/v1/stats/teams', '/api/v1/players/:id', '/api/v1/news',
      '/api/v1/drafts', '/api/v1/drafts/:slug', '/api/v1/transactions', '/api/v1/roster-moves', '/api/v1/lists/:slug', '/api/v1/suspensions', '/api/v1/playoffs',
      '/api/live?games=1,2 (Server-Sent Events)', '/api/live?draft=1 (Server-Sent Events)', '/api/live/state?ids=1,2'],
  });
});

v1.get('/league', (req, res) => {
  const s = getSettings();
  res.json({
    name: s.league_name, short_name: s.league_short, tagline: s.tagline, logo: abs(req, leagueLogoUrl(s)),
    colors: { primary: s.primary_color, accent: s.accent_color }, timezone: s.timezone,
    points: { win: s.points_win, otl: s.points_otl, sol: s.points_sol, tie: s.points_tie },
    tiebreakers: st.tiebreakerKeys(s).map(k => st.TIEBREAKERS.find(t => t.key === k).label),
    current_season: currentSeason(), seasons: allSeasons(),
  });
});

v1.get('/teams', (req, res) => {
  res.json(st.teamsMap().rows.filter(t => t.active).map(t => team(req, t)));
});

v1.get('/teams/:slug', (req, res) => {
  const t = st.teamsMap().bySlug.get(req.params.slug);
  if (!t) return res.status(404).json({ error: 'Team not found' });
  const season = seasonOf(req);
  const sid = season ? season.id : 0;
  const rec = st.standings(sid).rows.find(r => r.team.id === t.id);
  res.json({
    ...team(req, t),
    record: rec ? { gp: rec.gp, w: rec.w, l: rec.l, otl: rec.otl, sol: rec.sol, pts: rec.pts, gf: rec.gf, ga: rec.ga, streak: rec.streak } : null,
    roster: st.teamRoster(sid, t.id).map(p => ({ id: p.id, number: p.number, first_name: p.first_name, last_name: p.last_name, position: p.position, shoots: p.shoots, birth_year: birthYear(p), hometown: p.hometown, height: p.height, weight: p.weight, status: p.status, letter: p.letter })),
    staff: all('SELECT name, role FROM staff WHERE team_id = ? ORDER BY sort_order, id', t.id),
  });
});

v1.get('/standings', (req, res) => {
  const season = seasonOf(req);
  const sd = st.standings(season ? season.id : 0);
  // clinch: x (playoff spot), y (first in the division), z (first in the conference), e (eliminated)
  const marks = require('../lib/clinch').marks(sd.seasonId);
  const row = r => ({ rank: r.rank, team: team(req, r.team), gp: r.gp, w: r.w, l: r.l, otl: r.otl, sol: r.sol, t: r.t, pts: r.pts, pct: Number(r.pct.toFixed(3)), rw: r.rw, row: r.row, gf: r.gf, ga: r.ga, diff: r.diff, home: r.homeRec, away: r.awayRec, l10: r.l10, streak: r.streak, clinch: (marks.get(r.team.id) || {}).mark || null });
  res.json({ season, tiebreakers: sd.tiebreakers.map(t => t.label), clinch_marks: Object.fromEntries(require('../lib/clinch').legend(marks)), league: sd.rows.map(row), divisions: sd.byDivision.map(d => ({ name: d.name, teams: d.rows.map(row) })) });
});

// The bracket once the playoffs have started; before that, the picture from today's standings.
v1.get('/playoffs', (req, res) => {
  const season = seasonOf(req);
  const sid = season ? season.id : 0;
  const po = require('../lib/playoffs');
  const b = po.bracket(sid);
  const side = x => (x ? { team: team(req, x.team), seed: x.seed, wins: x.wins ?? null } : null);
  if (b) {
    return res.json({
      season, started: true, format: po.describe(b.format), champion: b.champion ? team(req, b.champion) : null,
      rounds: b.rounds.map(r => ({
        round: r.round, name: r.name, best_of: r.best_of,
        series: r.series.map(x => ({ high: side(x.high), low: side(x.low), bye: x.bye, status: x.status, winner: x.winner || null, games: x.games.filter(g => !g.auto_cancelled).map(g => game(req, g)) })),
      })),
    });
  }
  const p = po.plan(sid);
  res.json({
    season, started: false, format: po.describe(p.format),
    rounds: p.rounds, seeds: p.groups.map(g => ({ group: g.name || null, teams: g.teams.map(t => ({ seed: t.seed, how: t.how, team: team(req, t.team) })) })),
    first_round: p.totalRounds ? po.firstRound(p).map(m => ({ high: side(m.high), low: side(m.low) })) : [],
  });
});

v1.get('/schedule', (req, res) => {
  const season = seasonOf(req);
  const t = req.query.team ? st.teamsMap().bySlug.get(req.query.team) : null;
  const date = d => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : undefined);
  const games = st.scheduleFor(season ? season.id : 0, {
    teamId: t && t.id, from: date(req.query.from), to: date(req.query.to),
    gameType: ['regular', 'playoff', 'exhibition'].includes(req.query.type) ? req.query.type : undefined,
    status: ['scheduled', 'live', 'final', 'postponed', 'cancelled'].includes(req.query.status) ? req.query.status : undefined,
  });
  res.json(games.map(g => game(req, g)));
});

v1.get('/scoreboard', (req, res) => {
  const s = getSettings();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : fmt.todayISO(s.timezone);
  const rows = st.decorateGames(all('SELECT * FROM games WHERE date = ? AND auto_cancelled = 0 ORDER BY time, id', d));
  res.set('Cache-Control', 'no-store');
  res.json({ date: d, games: rows.map(g => ({ ...game(req, g), live: live.gameState(g.id) })) });
});

v1.get('/games/:id', (req, res) => {
  const d = st.gameDetail(Number(req.params.id));
  if (!d) return res.status(404).json({ error: 'Game not found' });
  const g = d.game;
  res.set('Cache-Control', 'no-store');
  res.json({
    ...game(req, { ...g, home: d.home, away: d.away }),
    period: g.period, clock: live.gameState(g).clock,
    shots: { home: d.shotTotals[d.home.id], away: d.shotTotals[d.away.id], by_period: d.shots },
    goals: d.goals.map(x => ({ period: x.period, time: x.time, team: x.team.abbr, strength: x.strength, gwg: !!x.gwg, empty_net: !!x.emptyNet, scorer: x.scorer && x.scorer.name, assists: [x.a1, x.a2].filter(Boolean).map(a => a.name), score: `${x.awayScore}-${x.homeScore}` })),
    penalties: d.penalties.map(x => ({ period: x.period, time: x.time, team: x.team.abbr, player: x.player && x.player.name, infraction: x.infraction, pim: x.pim })),
    goalies: d.goalies.map(x => ({ team: x.team.abbr, player: x.player && x.player.name, decision: x.decision, sa: x.sa, ga: x.ga, sv_pct: x.svp, toi: x.toiText })),
    three_stars: d.stars.filter(Boolean).map(x => ({ player: x.name, team: x.team && x.team.abbr })),
    players: [d.away, d.home].map(t => ({
      team: t.abbr,
      lines: (d.lineups[t.id] || []).map(p => ({ id: p.id, number: p.number, name: p.name, pos: p.pos, letter: p.letter || null, affiliate: p.rstatus === 'AP', g: p.g, a: p.a, pts: p.pts, plus_minus: p.pm, shots: p.sog, pim: p.pim, toi: p.toi == null ? null : fmt.toi(p.toi) })),
    })),
    attendance: g.attendance, officials: g.officials,
    // the crew the league assigned, once the game is under way, and whether the result is official (the referee signed the game sheet)
    ...crewOf(g),
    official: g.status === 'final' && !!g.official_at,
  });
});

function crewOf(g) {
  const crew = g.status === 'live' || g.status === 'final' ? require('../lib/officials').crew(g.id) : [];
  const role = r => crew.filter(o => o.crew_role === r).map(o => ({ name: o.name, number: o.number || null }));
  return { referees: role('referee'), linesmen: role('linesman') };
}

v1.get('/stats/skaters', (req, res) => {
  const season = seasonOf(req);
  const type = req.query.type === 'playoff' ? 'playoff' : 'regular';
  let rows = st.skaterStats(season ? season.id : 0, type).filter(r => r.pos !== 'G' && r.gp > 0);
  if (req.query.team) rows = rows.filter(r => r.team.slug === req.query.team);
  res.json(rows.slice(0, Number(req.query.limit) || 500).map(r => ({
    player_id: r.player_id, name: `${r.player.first_name} ${r.player.last_name}`, number: r.number, team: r.team.abbr, pos: r.pos,
    gp: r.gp, g: r.g, a: r.a, pts: r.pts, pim: r.pim, ppg: r.ppg, ppa: r.ppa, shg: r.shg, gwg: r.gwg,
    plus_minus: r.pm, shots: r.sog, shooting_pct: r.shp == null ? null : Number(r.shp.toFixed(3)), toi_per_game: r.atoi == null ? null : fmt.toi(r.atoi),
    captain: r.letter === 'C', alternate: r.letter === 'A', affiliate: r.rstatus === 'AP',
  })));
});

v1.get('/stats/goalies', (req, res) => {
  const season = seasonOf(req);
  const type = req.query.type === 'playoff' ? 'playoff' : 'regular';
  let rows = st.goalieStats(season ? season.id : 0, type).filter(r => r.gp > 0);
  if (req.query.team) rows = rows.filter(r => r.team.slug === req.query.team);
  res.json(rows.map(r => ({
    player_id: r.player_id, name: `${r.player.first_name} ${r.player.last_name}`, number: r.number, team: r.team.abbr,
    gp: r.gp, w: r.w, l: r.l, otl: r.otl, sol: r.sol, min: r.min, sa: r.sa, ga: r.ga, sv_pct: r.svp == null ? null : Number(r.svp.toFixed(3)), gaa: r.gaa == null ? null : Number(r.gaa.toFixed(2)), so: r.so,
  })));
});

v1.get('/stats/teams', (req, res) => {
  const season = seasonOf(req);
  res.json(st.teamStats(season ? season.id : 0).map(r => ({
    team: r.team.abbr, gp: r.gp, gf: r.gf, ga: r.ga, shots_for: r.sf, shots_against: r.sa, ppg: r.ppg, pp_opp: r.ppo,
    pp_pct: r.pppct, pk_pct: r.pkpct, shg: r.shg, pim: r.pim,
  })));
});

v1.get('/players/:id', (req, res) => {
  const p = get('SELECT * FROM players WHERE id = ?', Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Player not found' });
  const seasons = st.playerSeasons(p.id).map(r => ({ season: r.season_name, season_id: r.season_id, team: st.teamsMap().map.get(r.team_id).abbr, number: r.number }));
  res.json({ id: p.id, first_name: p.first_name, last_name: p.last_name, position: p.position, shoots: p.shoots, birth_year: birthYear(p), hometown: p.hometown, height: p.height, weight: p.weight, seasons, url: abs(req, `/players/${p.id}`) });
});

v1.get('/news', (req, res) => {
  const t = req.query.team ? st.teamsMap().bySlug.get(req.query.team) : null;
  const now = fmt.nowLocal(getSettings().timezone);
  const rows = t ? all('SELECT * FROM news WHERE published = 1 AND published_at <= ? AND team_id = ? ORDER BY published_at DESC LIMIT 30', now, t.id)
    : all('SELECT * FROM news WHERE published = 1 AND published_at <= ? ORDER BY published_at DESC LIMIT 30', now);
  res.json(rows.map(n => ({ title: n.title, summary: n.summary, published_at: n.published_at, url: abs(req, `/news/${n.slug}`), image: abs(req, n.image_url) })));
});

// ---- player movement ----
const draftLib = require('../lib/draft');
const tradesLib = require('../lib/trades');
const listsLib = require('../lib/lists');
const brief = t => (t ? { id: t.id, abbr: t.abbr, name: `${t.city} ${t.name}`, slug: t.slug, logo: teamLogoUrl(t) } : null);

v1.get('/drafts', (req, res) => {
  res.json(draftLib.allDrafts().filter(d => d.public).map(d => ({
    id: d.id, name: d.name, slug: d.slug, status: d.status, date: d.draft_date, rounds: d.rounds, picks: d.picks, made: d.made, url: abs(req, `/draft/${d.slug}`),
  })));
});
v1.get('/drafts/:slug', (req, res) => {
  const d = draftLib.bySlug(req.params.slug) || (Number(req.params.slug) ? get('SELECT * FROM drafts WHERE id = ?', Number(req.params.slug)) : null);
  if (!d || !d.public) return res.status(404).json({ error: 'Not found' });
  const b = draftLib.board(d.id);
  res.set('Cache-Control', 'no-store');
  res.json({
    id: d.id, name: d.name, slug: d.slug, status: d.status, rounds: d.rounds, order_type: d.order_type, seconds_per_pick: d.pick_seconds,
    on_the_clock: b.onClock ? { pick_id: b.onClock.id, round: b.onClock.round, pick: b.onClock.pick, overall: b.onClock.overall, team: brief(b.onClock.team), seconds_left: b.remaining == null ? null : Math.round(b.remaining) } : null,
    picks: b.picks.map(k => ({
      id: k.id, round: k.round, pick: k.pick, overall: k.overall, team: brief(k.team), from_team: brief(k.original),
      player: k.player_name ? { name: k.player_name, position: k.position, hometown: k.hometown, current_team: k.current_team, id: k.player_id } : null,
      passed: !!k.skipped, made_at: k.made_at,
    })),
  });
});
v1.get('/transactions', (req, res) => {
  const t = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  res.json(tradesLib.listTrades({ teamId: t ? t.id : null, status: ['approved'], limit: 100 }).map(x => ({
    id: x.id, date: x.decided_at, teams: x.sides.map(sd => ({ team: brief(sd.team), receives: sd.gets.map(i => ({ type: i.kind, description: i.description, from: brief(i.from) })) })),
  })));
});
v1.get('/roster-moves', (req, res) => {
  const t = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  const season = seasonOf(req);
  res.json(require('../lib/moves').list({ seasonId: season ? season.id : -1, teamId: t ? t.id : null, limit: 500 }).map(m => ({
    id: m.id, date: m.date, type: m.kind, description: m.text, team: brief(m.team), from_team: m.other ? brief(m.other) : null,
    player: { id: m.player_id, name: m.name, position: m.position },
  })));
});
v1.get('/suspensions', (req, res) => {
  const t = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  const all = req.query.all === '1';
  res.json(require('../lib/suspensions').list({ teamId: t ? t.id : null, publicOnly: true }).filter(x => all || x.current).map(x => ({
    id: x.id, status: x.state, person: { name: x.person_name, type: x.person_type, role: x.person_role, player_id: x.player_id }, team: brief(x.currentTeam),
    reason: x.infraction, length: x.lengthText, kind: x.kind, games: x.games, games_served: x.served, start_date: x.start_date, end_date: x.end_date,
    incident_game_id: x.game_id, games_missed: x.covered.map(g => ({ id: g.id, date: g.date, served: g.status === 'final' })),
  })));
});
v1.get('/lists/:slug', (req, res) => {
  const l = listsLib.getListBySlug(req.params.slug);
  if (!l || !l.public) return res.status(404).json({ error: 'Not found' });
  res.json({
    name: l.name, kind: l.kind, max_per_team: l.max_size,
    players: listsLib.entries(l.id).map(e => ({ team: e.team_abbr, name: e.name, position: e.pos, birth_year: e.dob ? Number(e.dob.slice(0, 4)) : null, hometown: e.home, current_team: e.current_team, player_id: e.external ? null : e.player_id })),
  });
});

module.exports = router;
