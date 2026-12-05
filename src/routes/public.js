'use strict';
const express = require('express');
const { all, get, words, searchWords, getVersion } = require('../db');
const st = require('../lib/stats');
const suspensions = require('../lib/suspensions');
const fmt = require('../lib/format');
const { teamLogoSvg, leagueLogoSvg } = require('../lib/logo');
const { buildCalendar } = require('../lib/ics');
const csv = require('../lib/csv');
const { getSettings } = require('../lib/settings');
const video = require('../lib/video');
const passes = require('../lib/passes');
const clinch = require('../lib/clinch');
const officials = require('../lib/officials');
const share = require('../lib/share');
const records = require('../lib/records');
const milestones = require('../lib/milestones');
const awards = require('../lib/awards');

const router = express.Router();

// ---------- shared helpers (also used by team sites) ----------
function notFound(msg = 'Not found') { const e = new Error(msg); e.status = 404; return e; }

// a story is on the site once it is published and its publish time (league time) has come
const liveNow = () => fmt.nowLocal(getSettings().timezone);
// A team's news is its own stories and the recaps of its games (recap.js); the league's own news
// (leagueOnly) leaves the recaps out. kind: 'recaps' or 'stories' (everything else).
function newsList({ teamId, leagueOnly, kind, limit = 12, offset = 0 } = {}) {
  const where = ['n.published = 1', 'n.published_at <= ?'];
  const p = [liveNow()];
  if (teamId) { where.push('(n.team_id = ? OR EXISTS (SELECT 1 FROM recaps r JOIN games g ON g.id = r.game_id WHERE r.news_id = n.id AND ? IN (g.home_team_id, g.away_team_id)))'); p.push(teamId, teamId); }
  if (leagueOnly) where.push('n.team_id IS NULL AND NOT EXISTS (SELECT 1 FROM recaps r WHERE r.news_id = n.id)');
  if (kind === 'recaps') where.push('EXISTS (SELECT 1 FROM recaps r WHERE r.news_id = n.id)');
  else if (kind === 'stories') where.push('NOT EXISTS (SELECT 1 FROM recaps r WHERE r.news_id = n.id)');
  return all(`SELECT n.*, t.slug AS team_slug, t.city AS team_city, t.name AS team_name, t.primary_color, t.secondary_color, t.abbr AS team_abbr, t.logo_url AS team_logo_url,
    (SELECT r.game_id FROM recaps r WHERE r.news_id = n.id) AS recap_game
    FROM news n LEFT JOIN teams t ON t.id = n.team_id WHERE ${where.join(' AND ')}
    ORDER BY n.published_at DESC, n.id DESC LIMIT ? OFFSET ?`, ...p, limit, offset)
    .map(n => ({ ...n, team: n.team_id ? { id: n.team_id, slug: n.team_slug, city: n.team_city, name: n.team_name, abbr: n.team_abbr, primary_color: n.primary_color, secondary_color: n.secondary_color, logo_url: n.team_logo_url } : null }));
}

function tickerGames(seasonId, today) {
  if (!seasonId) return [];
  const near = all(`SELECT * FROM games WHERE season_id = ? AND auto_cancelled = 0 AND date BETWEEN ? AND ? ORDER BY date, time, id`, seasonId, fmt.addDays(today, -1), fmt.addDays(today, 1));
  let rows = near;
  if (near.length < 6) {
    const past = all(`SELECT * FROM games WHERE season_id = ? AND date < ? AND status = 'final' ORDER BY date DESC, time DESC LIMIT 6`, seasonId, today);
    const fut = all(`SELECT * FROM games WHERE season_id = ? AND auto_cancelled = 0 AND date > ? ORDER BY date, time LIMIT 6`, seasonId, today);
    const m = new Map();
    for (const g of [...past, ...near, ...fut]) m.set(g.id, g);
    rows = [...m.values()].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')) || a.id - b.id);
  }
  return st.decorateGames(rows.slice(0, 24));
}

function teamRecord(seasonId, teamId) {
  const sd = st.standings(seasonId);
  const r = sd.rows.find(x => x.team.id === teamId);
  if (!r) return null;
  const div = sd.byDivision.find(d => d.rows.includes(r));
  return { ...r, divRank: div ? div.rows.indexOf(r) + 1 : null, divName: div ? div.name : '' };
}

function recStr(r) { return r ? `${r.w}-${r.l}-${r.otl}-${r.sol}` : ''; }

function recordsMap(seasonId) {
  const m = new Map();
  for (const r of st.standings(seasonId).rows) m.set(r.team.id, recStr(r));
  return m;
}

// Compact game-card data for lists (scores, shots, records).
function cards(games, seasonId) {
  const shots = st.shotTotalsFor(games.filter(g => g.status !== 'scheduled').map(g => g.id));
  const recs = seasonId ? recordsMap(seasonId) : new Map();
  return games.map(g => ({
    ...g,
    homeShots: shots.get(`${g.id}:${g.home_team_id}`) || 0,
    awayShots: shots.get(`${g.id}:${g.away_team_id}`) || 0,
    homeRec: recs.get(g.home_team_id) || '',
    awayRec: recs.get(g.away_team_id) || '',
  }));
}

function sponsors(teamId = null) {
  return teamId ? all('SELECT * FROM sponsors WHERE team_id = ? ORDER BY sort_order, name', teamId)
    : all('SELECT * FROM sponsors WHERE team_id IS NULL ORDER BY sort_order, name');
}

const helpers = { newsList, storyFor, liveNow, tickerGames, teamRecord, cards, sponsors, recStr };

router.use((req, res, next) => {
  const season = res.locals.season;
  res.locals.ticker = () => cards(tickerGames(season && season.id === res.locals.currentSeasonId ? season.id : res.locals.currentSeasonId, res.locals.today), res.locals.currentSeasonId);
  next();
});

// ---------- logos ----------
router.get('/logo/league.svg', (req, res) => {
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(leagueLogoSvg(getSettings()));
});
router.get('/logo/:slug.svg', (req, res, next) => {
  const t = st.teamsMap().bySlug.get(req.params.slug);
  if (!t) return next();
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(teamLogoSvg(t));
});

// ---------- home ----------
router.get('/', (req, res) => {
  const season = res.locals.season;
  const today = res.locals.today;
  const sid = season ? season.id : 0;
  // game recaps share the space with the league's own stories: four at most, unless there's room
  const stories = newsList({ kind: 'stories', limit: 9 }), recaps = newsList({ kind: 'recaps', limit: 9 });
  const news = [...stories, ...recaps.slice(0, Math.max(4, 9 - stories.length))]
    .sort((a, b) => String(b.published_at).localeCompare(String(a.published_at)) || b.id - a.id).slice(0, 9);
  const featured = news.find(n => n.featured) || news[0] || null;
  const todays = cards(st.scheduleFor(sid, { from: today, to: today }), sid);
  const lastDate = get(`SELECT MAX(date) AS d FROM games WHERE season_id = ? AND date < ? AND status = 'final'`, sid, today);
  const recent = lastDate && lastDate.d ? cards(st.scheduleFor(sid, { from: lastDate.d, to: lastDate.d }), sid) : [];
  const upcoming = cards(all(`SELECT * FROM games WHERE season_id = ? AND date > ? AND status = 'scheduled' ORDER BY date, time LIMIT 8`, sid, today).map(g => st.decorateGames([g])[0]), sid);
  res.render('public/home', {
    title: '', featured, news: news.filter(n => n !== featured).slice(0, 6),
    todays, recent, recentDate: lastDate && lastDate.d, upcoming,
    standings: st.standings(sid), leaders: st.leaders(sid, 5), sponsors: sponsors(),
  });
});

// ---------- scores (day view) ----------
router.get('/scores', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const today = res.locals.today;
  const dates = all('SELECT DISTINCT date FROM games WHERE season_id = ? AND auto_cancelled = 0 ORDER BY date', sid).map(r => r.date);
  let date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : null;
  if (!date) date = dates.includes(today) ? today : ([...dates].reverse().find(d => d <= today) || dates[0] || today);
  const idx = dates.indexOf(date);
  const prev = idx > 0 ? dates[idx - 1] : [...dates].reverse().find(d => d < date);
  const next = idx >= 0 ? dates[idx + 1] : dates.find(d => d > date);
  const games = cards(st.scheduleFor(sid, { from: date, to: date }), sid);
  // goal summaries for finished/live games
  const ids = games.filter(g => g.status !== 'scheduled').map(g => g.id);
  const goals = ids.length ? all(`SELECT e.game_id, e.team_id, e.period, e.elapsed, e.strength, p.first_name, p.last_name FROM game_events e LEFT JOIN players p ON p.id = e.player_id
    WHERE e.type = 'goal' AND e.game_id IN (${ids.map(() => '?').join(',')}) ORDER BY e.period, e.elapsed`, ...ids) : [];
  const stars = ids.length ? all(`SELECT g.id AS game_id, p1.first_name AS f1, p1.last_name AS l1, p2.first_name AS f2, p2.last_name AS l2, p3.first_name AS f3, p3.last_name AS l3
    FROM games g LEFT JOIN players p1 ON p1.id = g.star1_id LEFT JOIN players p2 ON p2.id = g.star2_id LEFT JOIN players p3 ON p3.id = g.star3_id
    WHERE g.id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
  // week strip around the selected date
  const strip = [];
  for (let i = -3; i <= 3; i++) {
    const d = fmt.addDays(date, i);
    strip.push({ date: d, has: dates.includes(d) });
  }
  res.render('public/scores', { title: `Scores · ${fmt.fmtDate(date, 'medium')}`, date, prev, next, games, goals, stars, strip });
});

// ---------- schedule ----------
router.get('/schedule', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const team = req.query.team ? st.teamsMap().bySlug.get(req.query.team) : null;
  const type = ['regular', 'playoff', 'exhibition'].includes(req.query.type) ? req.query.type : null;
  let games = st.scheduleFor(sid, { teamId: team && team.id, gameType: type });
  const months = [...new Set(games.map(g => g.date.slice(0, 7)))];
  const month = months.includes(req.query.month) ? req.query.month : null;
  if (month) games = games.filter(g => g.date.startsWith(month));
  const byDate = [];
  for (const g of cards(games, sid)) {
    const last = byDate[byDate.length - 1];
    if (last && last.date === g.date) last.games.push(g); else byDate.push({ date: g.date, games: [g] });
  }
  if (req.query.format === 'csv') {
    res.type('text/csv').attachment('schedule.csv');
    return res.send(csv.stringify(['Game', 'Date', 'Time', 'Away', 'Home', 'Venue', 'Status', 'Away Score', 'Home Score', 'Result'],
      games.map(g => [g.game_number || g.id, g.date, g.time, fmt.teamName(g.away), fmt.teamName(g.home), g.venue, g.status,
        g.status === 'final' ? g.away_score : '', g.status === 'final' ? g.home_score : '', g.final_type || ''])));
  }
  res.render('public/schedule', { title: team ? `${fmt.teamName(team)} Schedule` : 'Schedule & Results', byDate, team, type, months, month, total: games.length });
});

// ---------- standings ----------
router.get('/standings', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const sd = st.standings(sid);
  const view = ['division', 'conference', 'league'].includes(req.query.view) ? req.query.view : 'division';
  let groups;
  if (view === 'league') groups = [{ name: 'League Standings', rows: sd.rows }];
  else if (view === 'conference' && sd.hasConferences) groups = sd.byConference;
  else groups = sd.byDivision;
  const po = require('../lib/playoffs');
  const fmtP = po.getFormat();
  const cut = po.cutFor(view === 'conference' && !sd.hasConferences ? 'division' : view, sd.hasConferences, fmtP);
  const marks = clinch.marks(sid);
  res.render('public/standings', { title: 'Standings', sd, groups, view, cut, playoffRule: po.describe(fmtP), marks, clinchKey: clinch.legend(marks) });
});

// ---------- stats ----------
function sortRows(rows, key, dir, defaults) {
  if (!key) return rows;
  const d = dir === 'asc' ? 1 : -1;
  const val = r => {
    if (key === 'name') return r.player ? r.player.last_name : r.team.city;
    if (key === 'team') return r.team.abbr;
    return r[key];
  };
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === 'string') return d * x.localeCompare(y);
    return d * (x - y) || defaults(a, b);
  });
}

router.get('/stats', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const tab = ['skaters', 'goalies', 'teams'].includes(req.query.tab) ? req.query.tab : 'skaters';
  const type = req.query.type === 'playoff' ? 'playoff' : 'regular';
  const team = req.query.team ? st.teamsMap().bySlug.get(req.query.team) : null;
  const pos = ['F', 'D'].includes(req.query.pos) ? req.query.pos : null;
  let rows;
  if (tab === 'skaters') {
    rows = st.skaterStats(sid, type).filter(r => r.pos !== 'G' && r.gp > 0);
    if (team) rows = rows.filter(r => r.team_id === team.id);
    if (pos === 'D') rows = rows.filter(r => r.pos === 'D');
    if (pos === 'F') rows = rows.filter(r => r.pos !== 'D');
    rows = sortRows(rows, req.query.sort, req.query.dir, (a, b) => b.pts - a.pts);
  } else if (tab === 'goalies') {
    rows = st.goalieStats(sid, type).filter(r => r.gp > 0);
    if (team) rows = rows.filter(r => r.team_id === team.id);
    rows = sortRows(rows, req.query.sort, req.query.dir, (a, b) => b.w - a.w);
  } else {
    rows = sortRows(st.teamStats(sid, type), req.query.sort, req.query.dir, (a, b) => b.gfpg - a.gfpg);
  }
  if (req.query.format === 'csv') {
    res.type('text/csv').attachment(`${tab}-stats.csv`);
    if (tab === 'skaters') return res.send(csv.stringify(['Player', 'Team', 'Pos', 'GP', 'G', 'A', 'PTS', 'PIM', 'PPG', 'PPA', 'SHG', 'GWG', '+/-', 'SOG', 'S%', 'TOI/GP', 'P/GP'],
      rows.map(r => [`${r.player.first_name} ${r.player.last_name}`, r.team.abbr, r.pos, r.gp, r.g, r.a, r.pts, r.pim, r.ppg, r.ppa, r.shg, r.gwg, r.pm, r.sog, r.shp == null ? '' : (r.shp * 100).toFixed(1), r.atoi == null ? '' : fmt.toi(r.atoi), r.ptsPg.toFixed(2)])));
    if (tab === 'goalies') return res.send(csv.stringify(['Goalie', 'Team', 'GP', 'W', 'L', 'OTL', 'SOL', 'MIN', 'SA', 'GA', 'SV', 'SV%', 'GAA', 'SO'],
      rows.map(r => [`${r.player.first_name} ${r.player.last_name}`, r.team.abbr, r.gp, r.w, r.l, r.otl, r.sol, r.min, r.sa, r.ga, r.sv, r.svp == null ? '' : r.svp.toFixed(3), r.gaa == null ? '' : r.gaa.toFixed(2), r.so])));
    return res.send(csv.stringify(['Team', 'GP', 'GF', 'GA', 'GF/GP', 'GA/GP', 'SF/GP', 'SA/GP', 'PPG', 'PPO', 'PP%', 'PK%', 'SHG', 'PIM/GP'],
      rows.map(r => [fmt.teamName(r.team), r.gp, r.gf, r.ga, r.gfpg.toFixed(2), r.gapg.toFixed(2), r.sfpg.toFixed(1), r.sapg.toFixed(1), r.ppg, r.ppo, r.pppct == null ? '' : (r.pppct * 100).toFixed(1), r.pkpct == null ? '' : (r.pkpct * 100).toFixed(1), r.shg, r.pimpg.toFixed(1)])));
  }
  res.render('public/stats', { title: 'Statistics', tab, type, team, pos, rows, sort: req.query.sort || '', dir: req.query.dir || 'desc', leaders: st.leaders(sid, 5, type) });
});

// ---------- teams ----------
router.get('/teams', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const sd = st.standings(sid);
  const groups = sd.byDivision.map(d => ({ name: d.name, teams: d.rows }));
  res.render('public/teams', { title: 'Teams', groups });
});

function teamPageData(team, seasonId, today) {
  const rec = teamRecord(seasonId, team.id);
  const games = cards(st.scheduleFor(seasonId, { teamId: team.id }), seasonId);
  const next = games.find(g => g.status === 'scheduled' && g.date >= today) || null;
  const liveGame = games.find(g => g.status === 'live') || null;
  const recent = games.filter(g => g.status === 'final').slice(-5).reverse();
  const roster = suspensions.decorateRoster(st.teamRoster(seasonId, team.id).filter(p => !['released', 'traded'].includes(p.status)), { publicOnly: true });
  const skaters = st.skaterStats(seasonId).filter(r => r.team_id === team.id && r.pos !== 'G');
  const goalies = st.goalieStats(seasonId).filter(r => r.team_id === team.id);
  const pstat = new Map(skaters.map(r => [r.player_id, r]));
  const gstat = new Map(goalies.map(r => [r.player_id, r]));
  const leaders = {
    points: [...skaters].sort((a, b) => b.pts - a.pts || b.g - a.g)[0],
    goals: [...skaters].sort((a, b) => b.g - a.g || b.pts - a.pts)[0],
    assists: [...skaters].sort((a, b) => b.a - a.a || b.pts - a.pts)[0],
    goalie: [...goalies].sort((a, b) => b.gp - a.gp)[0],
  };
  const staff = suspensions.decorateStaff(all('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order, id', team.id), { publicOnly: true });
  const ts = st.teamStats(seasonId).find(r => r.team.id === team.id) || null;
  // clinched a playoff spot or first place (an elimination isn't shown on the team's own page)
  const cm = clinch.marks(seasonId).get(team.id);
  const clinched = cm && cm.mark !== 'e' ? { ...cm, what: cm.mark === 'x' ? 'Playoff spot' : cm.mark === 'z' ? `First in ${team.conference || 'the conference'}` : cm.title === clinch.FIRST || !rec || !rec.divName ? 'First place' : `First in ${rec.divName}` } : null;
  return { rec, games, next, liveGame, recent, roster, skaters, goalies, pstat, gstat, leaders, staff, ts, clinched };
}
helpers.teamPageData = teamPageData;

router.get('/teams/:slug', (req, res, next) => {
  const team = st.teamsMap().bySlug.get(req.params.slug);
  if (!team) return next();
  const sid = res.locals.season ? res.locals.season.id : 0;
  const data = teamPageData(team, sid, res.locals.today);
  const siteUrl = team.custom_domain ? `https://${team.custom_domain}` : `/sites/${team.slug}`;
  const r = data.rec;
  const description = `${fmt.teamName(team)}${r ? `: ${recStr(r)}${r.divRank && r.divName ? `, ${fmt.ordinal(r.divRank)} in the ${r.divName}` : ''}` : ''}. Schedule, results, roster, stats and news.`;
  res.render('public/team', { title: fmt.teamName(team), description, team, siteUrl, news: newsList({ teamId: team.id, limit: 4 }), ...data });
});

function calendar(req, res, games, name) {
  const s = getSettings();
  res.type('text/calendar').set('Content-Disposition', 'inline; filename="schedule.ics"');
  res.send(buildCalendar({ name, games, tz: s.timezone, origin: res.locals.origin, host: req.get('host') || 'localhost' }));
}
router.get('/teams/:slug/schedule.ics', (req, res, next) => {
  const team = st.teamsMap().bySlug.get(req.params.slug);
  if (!team || !res.locals.season) return next();
  calendar(req, res, st.scheduleFor(res.locals.season.id, { teamId: team.id }), `${fmt.teamName(team)} Schedule`);
});
router.get('/schedule.ics', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  calendar(req, res, st.scheduleFor(sid), `${getSettings().league_name} Schedule`);
});

// ---------- players ----------
function playerPageData(id, seasonId) {
  const p = get('SELECT * FROM players WHERE id = ?', Number(id));
  if (!p) return null;
  const seasons = st.playerSeasons(p.id);
  const cur = seasons.find(x => x.season_id === seasonId) || seasons[0] || null;
  const team = cur ? st.teamsMap().map.get(cur.team_id) : null;
  const isG = p.position === 'G';
  const career = [];
  const seen = new Set();
  for (const ss of seasons) {
    if (seen.has(ss.season_id)) continue;
    seen.add(ss.season_id);
    for (const type of ['regular', 'playoff']) {
      const rows = isG ? st.goalieStats(ss.season_id, type).filter(r => r.player_id === p.id)
        : st.skaterStats(ss.season_id, type).filter(r => r.player_id === p.id);
      for (const r of rows) career.push({ season: ss.season_name, type, ...r });
      if (!rows.length && type === 'regular') {
        const t = st.teamsMap().map.get(ss.team_id);
        career.push({ season: ss.season_name, type, team: t, gp: 0, g: 0, a: 0, pts: 0, pim: 0, ppg: 0, shg: 0, gwg: 0, pm: 0, sog: 0, shp: null, atoi: null, w: 0, l: 0, otl: 0, sol: 0, so: 0, sa: 0, ga: 0, svp: null, gaa: null, min: 0 });
      }
    }
  }
  const log = cur ? st.playerGameLog(p.id, cur.season_id) : [];
  const line = career.find(c => cur && c.season === cur.season_name && c.type === 'regular') || null;
  // player movement: draft selections, approved trades and public list rights
  const moves = [];
  for (const k of all(`SELECT k.*, d.name AS draft_name, d.slug AS draft_slug FROM draft_picks k JOIN drafts d ON d.id = k.draft_id
    WHERE k.player_id = ? AND d.public = 1 ORDER BY k.made_at`, p.id)) {
    const t = st.teamsMap().map.get(k.team_id);
    moves.push({ date: k.made_at, kind: 'Draft', text: `Selected by the ${t ? t.city + ' ' + t.name : 'team'} in round ${k.round} (#${k.overall} overall)`, link: `/draft/${k.draft_slug}`, sub: k.draft_name });
  }
  for (const i of all(`SELECT i.*, t.decided_at FROM trade_items i JOIN trades t ON t.id = i.trade_id WHERE i.player_id = ? AND t.status = 'approved' ORDER BY t.decided_at`, p.id)) {
    const from = st.teamsMap().map.get(i.from_team_id), to = st.teamsMap().map.get(i.to_team_id);
    moves.push({ date: i.decided_at, kind: 'Trade', text: `Traded from the ${from ? from.city + ' ' + from.name : '?'} to the ${to ? to.city + ' ' + to.name : '?'}`, link: '/transactions' });
  }
  for (const m of require('../lib/moves').list({ playerId: p.id, limit: 50 })) {
    const team = m.team ? `${m.team.city} ${m.team.name}` : 'team';
    const text = m.kind === 'released' ? `Released by the ${team}` : m.kind === 'moved' ? `Moved ${m.other ? `from the ${m.other.city} ${m.other.name} ` : ''}to the ${team}`
      : m.kind === 'ap' ? `Added by the ${team} as an affiliate player (AP)` : `Added to the ${team} roster`;
    moves.push({ date: m.date, kind: m.kind === 'released' ? 'Release' : m.kind === 'moved' ? 'Move' : 'Roster', text, link: '/transactions' });
  }
  moves.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const rights = all(`SELECT e.team_id, l.name AS list_name, l.slug FROM list_entries e JOIN player_lists l ON l.id = e.list_id WHERE e.player_id = ? AND l.public = 1 ORDER BY l.sort_order`, p.id)
    .map(r => ({ ...r, team: st.teamsMap().map.get(r.team_id) }));
  // discipline: the suspension in effect (if any) and the published record
  const gameById = id => (id ? st.decorateGames(all('SELECT * FROM games WHERE id = ?', id))[0] || null : null);
  const discipline = suspensions.forPlayer(p.id, { publicOnly: true }).map(x => ({ ...x, incident: gameById(x.game_id) }));
  const susp = discipline.find(x => x.current) || null;
  if (susp) susp.nextGame = susp.upcomingGames[0] ? gameById(susp.upcomingGames[0].id) : null;
  if (cur && susp) cur.susp = susp;
  const who = [fmt.posName(p.position), team ? fmt.teamName(team) : null].filter(Boolean).join(', ');
  const nums = line ? (isG ? `${line.gp} GP, ${line.w} W, ${fmt.num(line.gaa)} GAA, ${fmt.pct(line.svp)} SV%` : `${line.gp} GP, ${line.g} G, ${line.a} A, ${line.pts} PTS`) : '';
  const description = `${p.first_name} ${p.last_name}${who ? ` (${who})` : ''}${nums && cur ? `: ${nums} in ${cur.season_name}` : ''}. Career stats, game log and profile.`;
  return { title: `${p.first_name} ${p.last_name}`, description, p, cur, team, career, log, line, isG, moves, rights, susp, discipline,
    honours: awards.forPlayer(p.id), milestones: milestones.forPlayer(p.id, 10) };
}
helpers.playerPageData = playerPageData;

router.get('/players/:id', (req, res, next) => {
  const data = playerPageData(req.params.id, res.locals.season && res.locals.season.id);
  if (!data) return next();
  res.render('public/player', data);
});

// ---------- game centre ----------
function gamePageData(id) {
  const d = st.gameDetail(Number(id));
  if (!d) return null;
  const g = d.game;
  const A = fmt.teamName(d.away), H = fmt.teamName(d.home), when = fmt.fmtDate(g.date, 'medium');
  const played = g.status === 'final' || g.status === 'live';
  const title = played ? `${d.away.abbr} ${g.away_score}, ${d.home.abbr} ${g.home_score} (${g.status === 'live' ? 'Live' : fmt.statusText(g)}) · ${when}`
    : `${d.away.abbr} @ ${d.home.abbr} · ${when}${g.status === 'scheduled' ? '' : ` (${fmt.statusText(g)})`}`;
  const description = g.status === 'final' ? `${fmt.statusText(g)}: ${A} ${g.away_score}, ${H} ${g.home_score} on ${fmt.fmtDate(g.date, 'long')}. Box score, scoring summary, penalties and player stats.`
    : g.status === 'live' ? `Live: ${A} ${g.away_score}, ${H} ${g.home_score}. Follow every goal and penalty as it happens.`
    : `${A} at ${H}, ${fmt.fmtDate(g.date, 'long')}${g.time && g.status === 'scheduled' ? ' at ' + fmt.fmtTime(g.time) : ''}${g.venue ? ', ' + g.venue : ''}${g.status === 'scheduled' ? '' : ' (' + fmt.statusText(g).toLowerCase() + ')'}. Game preview, season series and players to watch.`;
  // the link preview: the game's score image (share.js); the recap story once it is on the site
  // milestones: in the scoring summary at the goal they came on, and in a list of their own
  const ms = milestones.forGame(g), msByGoal = new Map();
  for (const m of ms) if (m.goal_id) msByGoal.set(m.goal_id, [...(msByGoal.get(m.goal_id) || []), m]);
  const data = { title, description, d, g, ...gameSuspensions(g), video: video.summary(g), ...gameOfficials(g, played),
    ogImage: share.url(g.id), recapLink: g.status === 'final' ? require('../lib/recap').published(g.id) : null,
    milestones: milestones.collapse(ms), msByGoal };
  if (g.status === 'scheduled' || g.status === 'postponed' || g.status === 'cancelled') {
    const h2h = st.headToHead(g.season_id, g.home_team_id, g.away_team_id);
    const recH = teamRecord(g.season_id, g.home_team_id), recA = teamRecord(g.season_id, g.away_team_id);
    const ts = st.teamStats(g.season_id);
    const tsH = ts.find(r => r.team.id === g.home_team_id), tsA = ts.find(r => r.team.id === g.away_team_id);
    const sk = st.skaterStats(g.season_id).filter(r => r.pos !== 'G');
    const gs = st.goalieStats(g.season_id);
    const topH = sk.filter(r => r.team_id === g.home_team_id).slice(0, 3);
    const topA = sk.filter(r => r.team_id === g.away_team_id).slice(0, 3);
    const gH = gs.filter(r => r.team_id === g.home_team_id).sort((a, b) => b.gp - a.gp).slice(0, 2);
    const gA = gs.filter(r => r.team_id === g.away_team_id).sort((a, b) => b.gp - a.gp).slice(0, 2);
    Object.assign(data, { preview: true, h2h, recH, recA, tsH, tsA, topH, topA, gH, gA });
  }
  return data;
}
helpers.gamePageData = gamePageData;

// The crew who worked the game, and whether the referee signed the game sheet (the names only: the
// signatures stay with the league office)
function gameOfficials(g, played) {
  if (!played) return { crew: null, sheet: null };
  const crew = officials.crew(g.id), sh = g.status === 'final' ? officials.sheet(g) : null;
  return {
    crew: crew.length ? officials.crewNames(crew) : null,
    sheet: sh && sh.official ? { referee: sh.so.referee ? sh.so.referee.name : null, coaches: ['away', 'home'].filter(k => sh.so[k]).length } : null,
  };
}

// Players and staff serving a (published) suspension in this game, for the game sheet
function gameSuspensions(g) {
  const roster = st.rosterIndex(g.season_id);
  const list = suspensions.forGame(g.id, { publicOnly: true }).map(x => {
    const r = x.s.player_id ? roster.get(`${x.team_id}:${x.s.player_id}`) : null;
    return {
      id: x.s.id, team_id: x.team_id, player_id: x.s.player_id, isStaff: x.s.isStaff, name: x.s.person_name, role: x.s.person_role,
      number: r ? r.number : '', pos: x.s.player_id ? ((st.playersMap().get(x.s.player_id) || {}).position || '') : '',
      why: x.s.infraction, note: suspensions.gameNote(x), served: x.served,
    };
  }).sort((a, b) => Number(a.isStaff) - Number(b.isStaff) || String(a.name).localeCompare(String(b.name)));
  return { suspended: list, penSusp: suspensions.byEvent(g.id, { publicOnly: true }) };
}

// The box score a game page loads again after each goal or shot while the game is live. Everyone
// watching asks for it at the same moment, so it is built once per change and shared; after a few
// seconds it is built again anyway, as its clock has moved on.
const boxes = new Map();
function gameBox(req, res, next) {
  const key = `${req.params.id}|${res.locals.L}|${res.locals.LG}`;
  const v = getVersion(), hit = boxes.get(key);
  if (hit && hit.v === v && Date.now() - hit.at < 10000) return res.type('html').send(hit.html);
  const data = gamePageData(req.params.id);
  if (!data) return next();
  res.render('public/_gamebox', data, (err, html) => {
    if (err) return next(err);
    if (boxes.size >= 200) boxes.clear();
    boxes.set(key, { v, at: Date.now(), html });
    res.type('html').send(html);
  });
}
helpers.gameBox = gameBox;

// The game's video, for this viewer: what the page shows above the box score, and what it loads
// again when the camera starts or stops or a replay is ready (so never kept by a browser or cache)
function gameVideo(req, g) {
  return video.panel(g, req.user, { part: req.query.part });
}
helpers.gameVideo = gameVideo;
function videoPanel(req, res, next) {
  const g = get('SELECT * FROM games WHERE id = ?', Number(req.params.id));
  if (!g) return next();
  const tm = st.teamsMap().map;
  res.set('Cache-Control', 'no-store');
  res.render('public/_video', { g, vp: gameVideo(req, g), vH: tm.get(g.home_team_id), vA: tm.get(g.away_team_id) });
}
helpers.videoPanel = videoPanel;

router.get('/games/:id/video', videoPanel);
// the score images: wide for link previews, Facebook and X; square for Instagram
router.get('/games/:id/share.png', share.serve('wide'));
router.get('/games/:id/square.png', share.serve('square'));
router.get('/games/:id', (req, res, next) => {
  if (req.query.fragment) return gameBox(req, res, next);
  const data = gamePageData(req.params.id);
  if (!data) return next();
  if (req.user) res.set('Cache-Control', 'private, no-store');
  res.render('public/game', { ...data, watch: gameVideo(req, data.g) });
});

// ---------- watch: every game live on its page, and the replays ----------
router.get('/watch', (req, res) => {
  const teamId = Number(req.query.team) || null;
  const team = teamId ? st.teamsMap().map.get(teamId) || null : null;
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const w = video.watchPage({ teamId: team ? team.id : null, page });
  if (req.user) res.set('Cache-Control', 'private, no-store');   // what it offers depends on the fan's passes
  res.render('public/watch', {
    title: team ? `Watch the ${team.city} ${team.name}` : 'Watch',
    description: `Watch ${getSettings().league_name} games live, and the replays of every game.`,
    w, team, access: video.access(), canWatch: video.canWatch(req.user),
    passOffer: passes.offer(null), gamePass: passes.onSale() && !!passes.prices().game,
    freeGames: [...w.liveNow, ...w.upcoming].some(x => x.g.free_video) || w.replays.some(x => x.g.free_video),
  });
});

// ---------- playoffs ----------
router.get('/playoffs', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const po = require('../lib/playoffs');
  const bracket = po.bracket(sid);
  if (bracket) return res.render('public/playoffs', { title: 'Playoffs', bracket, describe: po.describe });
  // playoff games entered by hand (no bracket): grouped by their series name
  const rounds = st.playoffSeries(sid);
  if (rounds.length) return res.render('public/playoffs', { title: 'Playoffs', rounds, champion: po.handChampion(rounds) });
  // not started: the playoff picture from today's standings
  const plan = po.plan(sid);
  res.render('public/playoffs', { title: 'Playoffs', plan, first: plan.totalRounds ? po.firstRound(plan) : [], describe: po.describe, marks: clinch.marks(sid) });
});


// ---------- the records book ----------
router.get('/records', (req, res) => {
  const type = req.query.type === 'playoff' ? 'playoff' : 'regular';
  res.render('public/records', {
    title: type === 'playoff' ? 'Playoff Records' : 'Records',
    description: `${getSettings().league_name} records: career leaders, the best seasons and games, and team records${type === 'playoff' ? ' in the playoffs' : ''}.`,
    type, b: records.book(type), latest: milestones.latest(10),
  });
});

// ---------- season awards ----------
router.get('/awards', (req, res) => {
  const season = res.locals.season;
  res.render('public/awards', {
    title: season ? `${season.name} Awards` : 'Awards',
    description: `${getSettings().league_name} award winners${season ? ` for ${season.name}` : ''}: the scoring champion, the top goaltender, the league champion and more.`,
    list: season ? awards.forSeason(season.id) : [],
  });
});
router.get('/awards/:id', (req, res, next) => {
  const t = awards.getType(req.params.id);
  if (!t) return next();
  const how = t.description || (t.auto && awards.AUTO[t.auto] ? awards.AUTO[t.auto].how : '');
  res.render('public/award', { title: t.name, description: `Every winner of the ${getSettings().league_name} ${t.name}.`, t: { ...t, how }, rows: awards.history(t.id) });
});

// ---------- season archive: every season, with plain links (search engines follow them) ----------
router.get('/seasons', (req, res) => {
  const list = res.locals.seasons.map(x => ({
    ...x,
    games: get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND status = 'final'", x.id).n,
    champion: require('../lib/playoffs').champion(x.id),
    leader: (st.standings(x.id).rows[0] || null),
  }));
  res.render('public/seasons', { title: 'Season Archive', description: `Every ${getSettings().league_name} season: champions, standings, schedules, statistics and playoffs.`, list });
});

// ---------- for search engines and phones ----------
const xmlEsc = v => String(v).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(['User-agent: *', 'Disallow: /admin', 'Disallow: /login', 'Disallow: /signup', 'Disallow: /forgot', 'Disallow: /reset', 'Disallow: /account', 'Disallow: /api/', 'Disallow: /embed/', 'Disallow: /*?fragment=', '', `Sitemap: ${res.locals.origin}/sitemap.xml`, ''].join('\n'));
});
router.get('/sitemap.xml', (req, res) => {
  const base = res.locals.origin, sid = res.locals.currentSeasonId || 0;
  const urls = [];
  const add = (loc, lastmod) => urls.push(`<url><loc>${xmlEsc(base + loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`);
  for (const p of ['/', '/scores', '/schedule', '/standings', '/stats', '/teams', '/playoffs', '/news', '/transactions', '/suspensions', '/draft', '/lists', '/seasons', '/records', '/records?type=playoff', '/awards', '/about']) add(p);
  for (const t of st.teamsMap().rows.filter(x => x.active)) add(`/teams/${t.slug}`);
  for (const x of all("SELECT DISTINCT player_id FROM roster WHERE season_id = ? AND status NOT IN ('released', 'traded')", sid)) add(`/players/${x.player_id}`);
  for (const g of all("SELECT id FROM games WHERE season_id = ? AND auto_cancelled = 0 AND status != 'cancelled' ORDER BY date, time, id", sid)) add(`/games/${g.id}`);
  for (const n of all('SELECT slug, published_at FROM news WHERE published = 1 AND published_at <= ? ORDER BY published_at DESC LIMIT 2000', liveNow())) add(`/news/${n.slug}`, n.published_at.slice(0, 10));
  for (const x of res.locals.seasons.filter(y => y.id !== sid)) for (const p of ['/standings', '/schedule', '/stats', '/playoffs']) add(`${p}?season=${x.id}`);
  res.type('application/xml').set('Cache-Control', 'public, max-age=3600')
    .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
});
// "Add to home screen" on a phone: the league's name, colours and logo. Opened from the home
// screen it runs as an app (standalone), which an iPhone needs before it shows the league's alerts.
router.get('/manifest.webmanifest', (req, res) => {
  const s = getSettings();
  const icons = [];
  const logo = s.logo_url || '';
  if (/\.svg(\?|$)/i.test(logo) || !logo) icons.push({ src: logo || '/logo/league.svg', sizes: 'any', type: 'image/svg+xml' });
  else if (logo.startsWith('/uploads/')) {
    const size = require('../lib/imagesize').ofFile(require('path').join(require('../db').UPLOAD_DIR, logo.slice('/uploads/'.length).split('?')[0]));
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[(logo.match(/\.(\w+)(\?|$)/) || [])[1]] || undefined;
    if (size) icons.push({ src: logo, sizes: `${size.w}x${size.h}`, type });
  }
  res.type('application/manifest+json').set('Cache-Control', 'public, max-age=3600').send(JSON.stringify({
    name: s.league_name, short_name: s.league_short || s.league_name, start_url: '/', display: 'standalone',
    theme_color: fmt.safeColor(s.primary_color), background_color: '#f2f4f8', icons,
  }));
});

// ---------- news ----------
router.get('/news', (req, res) => {
  const team = req.query.team ? st.teamsMap().bySlug.get(req.query.team) : null;
  const kind = ['recaps', 'stories'].includes(req.query.kind) ? req.query.kind : '';
  const page = Math.max(1, Number(req.query.page) || 1);
  const per = 12;
  const items = newsList({ teamId: team && team.id, kind, limit: per + 1, offset: (page - 1) * per });
  // the Stories / Game recaps choice, once the league has recaps on the site
  const hasRecaps = !!get('SELECT 1 AS x FROM recaps r JOIN news n ON n.id = r.news_id WHERE n.published = 1 LIMIT 1');
  res.render('public/news', { title: kind === 'recaps' ? 'Game Recaps' : 'News', items: items.slice(0, per), hasMore: items.length > per, page, team, kind, hasRecaps });
});

// A story not on the site yet (a draft, or one scheduled for later) can be previewed by whoever can edit it.
function storyFor(req, slug) {
  const n = get(`SELECT n.*, t.slug AS team_slug, (SELECT r.game_id FROM recaps r WHERE r.news_id = n.id) AS recap_game
    FROM news n LEFT JOIN teams t ON t.id = n.team_id WHERE n.slug = ?`, slug);
  if (!n) return null;
  if (n.published && n.published_at <= liveNow()) return n;
  const u = req.user;
  const canEdit = u && (u.role === 'admin' || (u.role === 'team' && u.team_id && u.team_id === n.team_id));
  return canEdit ? { ...n, preview: n.published ? `Scheduled: this story appears on the site ${fmt.fmtDate(n.published_at.slice(0, 10), 'medium')} at ${fmt.fmtTime(n.published_at.slice(11, 16))}.` : 'Draft: only people who can edit this story see it.' } : null;
}
// a story's link preview: its summary (or opening lines), and its photo
function storyMeta(n) {
  return { description: n.summary || require('../lib/markdown').plain(n.body, 180), ogType: 'article', ogImage: n.image_url || '' };
}
helpers.storyMeta = storyMeta;
router.get('/news/:slug', (req, res, next) => {
  const n = storyFor(req, req.params.slug);
  if (!n) return next();
  const team = n.team_id ? st.teamsMap().map.get(n.team_id) : null;
  if (n.preview) res.set('Cache-Control', 'no-store');
  res.render('public/article', { title: n.title, ...storyMeta(n), n, team, more: newsList({ limit: 5 }).filter(x => x.id !== n.id).slice(0, 4) });
});

// ---------- search ----------
router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  let players = [], teams = [], news = [];
  // each word typed matches the start of a word, ignoring accents and capitals: "levesque" finds Lévesque
  const ws = searchWords(q);
  if (ws.join('').length >= 2) {
    const likes = ws.map(w => `% ${w}%`);
    const match = col => likes.map(() => `words(${col}) LIKE ?`).join(' AND ');
    const sid = res.locals.currentSeasonId;
    // a player traded this season has two roster rows: show them once, with the team they're on now
    players = all(`SELECT p.*, r.number, r.team_id FROM players p
      LEFT JOIN roster r ON r.id = (SELECT r2.id FROM roster r2 WHERE r2.player_id = p.id AND r2.season_id = ? ORDER BY r2.status IN ('traded', 'released'), r2.id DESC LIMIT 1)
      WHERE ${match("p.first_name || ' ' || p.last_name")} ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE LIMIT 40`, sid, ...likes)
      .map(p => ({ ...p, team: p.team_id ? st.teamsMap().map.get(p.team_id) : null }));
    teams = st.teamsMap().rows.filter(t => { const hay = words(`${t.city} ${t.name} ${t.abbr}`); return ws.every(w => hay.includes(' ' + w)); });
    news = all(`SELECT * FROM news WHERE published = 1 AND published_at <= ? AND ${match("title || ' ' || COALESCE(summary, '')")} ORDER BY published_at DESC LIMIT 10`, liveNow(), ...likes);
  }
  res.render('public/search', { title: 'Search', q, players, teams, news });
});

// ---------- about ----------
router.get('/about', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  res.render('public/about', { title: 'About the League', groups: st.standings(sid).byDivision, sponsors: sponsors() });
});

module.exports = router;
module.exports.helpers = helpers;
module.exports.notFound = notFound;
