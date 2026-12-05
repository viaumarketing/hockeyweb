'use strict';
// The records book: the league's best careers, seasons and games, counted from the final games on
// this site (the regular season and the playoffs apart; exhibition games never count). It is worked
// out again whenever any season's final results change.

const { all, get, resultsVersion } = require('../db');
const st = require('./stats');
const fmt = require('./format');
const { getSettings } = require('./settings');

const TYPES = ['regular', 'playoff'];
const SHOW = { career: 10, season: 5, game: 5, team: 5 };
// A goalie's season counts for the goals-against average and save percentage records (and awards)
// once they have played this share of the season's games.
const GOALIE_SHARE = 0.4;

const seasonsInOrder = () => all('SELECT * FROM seasons ORDER BY start_date, id');
// One version for every season's final results: the book changes when any of them does.
const version = () => all('SELECT id FROM seasons ORDER BY id').map(x => resultsVersion(x.id)).join('.');

// The first season the site has results for: career numbers count from it.
function firstSeason() {
  return get(`SELECT s.* FROM seasons s WHERE EXISTS (SELECT 1 FROM games g WHERE g.season_id = s.id AND g.status = 'final'
    AND g.game_type IN ('regular', 'playoff')) ORDER BY s.start_date, s.id LIMIT 1`) || null;
}

// Whether a season's regular season (or playoffs) is still being played: only the current season
// can be, while it has games left.
function underway(season, type = 'regular') {
  if (!season || !season.is_current) return false;
  if (type === 'regular') return !require('./clinch').status(season.id).over;
  return !!get("SELECT 1 FROM games WHERE season_id = ? AND game_type = 'playoff' AND status NOT IN ('final', 'cancelled') LIMIT 1", season.id);
}

// Regular-season games each team plays: the most any team has played and has left to play.
function seasonLength(seasonId) {
  const left = require('./clinch').status(seasonId).left;
  return st.standings(seasonId).rows.reduce((m, r) => Math.max(m, r.gp + (left.get(r.team.id) || 0)), 0);
}
const goalieMinGames = seasonId => Math.max(1, Math.ceil(seasonLength(seasonId) * GOALIE_SHARE));

// A season's players with what they did for every team they played for that season added up:
// { skaters, goalies }. team is the one they played the most games for.
function seasonPlayers(seasonId, type = 'regular') {
  return st.memo(`seasonplayers:${seasonId}:${type}`, () => {
    const gameLen = 3 * getSettings().period_minutes * 60;
    const add = (m, r, keys) => {
      let x = m.get(r.player_id);
      if (!x) m.set(r.player_id, x = { player: r.player, team: r.team, number: r.number, most: -1, teams: [], ...Object.fromEntries(keys.map(k => [k, 0])) });
      if (r.gp > x.most) Object.assign(x, { team: r.team, number: r.number, most: r.gp });
      if (!x.teams.some(t => t.id === r.team.id)) x.teams.push(r.team);
      for (const k of keys) x[k] += r[k] || 0;
      return x;
    };
    const sk = new Map(), gk = new Map();
    for (const r of st.skaterStats(seasonId, type)) if (r.pos !== 'G') add(sk, r, ['gp', 'g', 'a', 'pts', 'pim', 'ppg', 'shg', 'gwg', 'pm']);
    for (const r of st.goalieStats(seasonId, type)) add(gk, r, ['gp', 'w', 'l', 'otl', 'sol', 'so', 'sa', 'ga', 'toi']);
    const goalies = [...gk.values()].map(x => ({ ...x, gaa: x.toi ? (x.ga * gameLen) / x.toi : null, svp: x.sa ? (x.sa - x.ga) / x.sa : null }));
    return { skaters: [...sk.values()], goalies };
  }, resultsVersion(seasonId));
}

// The best n rows, best first. rows come in the order they happened (or the order ties go in): ties
// keep it, so whoever got there first leads, and share a rank. more: rows past n tied with the last.
function best(rows, n, low = false) {
  const sorted = rows.filter(r => r.v != null).sort((a, b) => (low ? a.v - b.v : b.v - a.v));
  const out = sorted.slice(0, n).map(r => ({ ...r }));
  out.forEach((r, i) => { r.rank = i && out[i - 1].v === r.v ? out[i - 1].rank : i + 1; });
  let more = 0;
  while (out.length === n && n + more < sorted.length && sorted[n + more].v === out[n - 1].v) more++;
  return { rows: out, more };
}
// a record: what it is, who can hold it (a player or a team), how its value reads, and its best rows
const record = (key, label, rows, { n, who = 'player', show = 'int', low = false, note = '' } = {}) => ({ key, label, who, show, note, ...best(rows, n, low) });
// rows with the value v from f; only those above zero unless any value counts (a goals-against average)
const valued = (rows, f, any = false) => rows.map(r => ({ ...r, v: f(r) })).filter(r => r.v != null && (any || r.v > 0));

const abbrs = teams => teams.map(t => t.abbr).join(' / ');
const day = g => `${fmt.fmtDate(g.date, 'day')}, ${g.date.slice(0, 4)}`;
const versus = (home, opp) => `${home ? 'vs' : 'at'} ${opp ? opp.abbr : '?'}`;
const soFar = now => (now ? ' (so far)' : '');

// Career totals of every player: { skaters, goalies }, with the seasons they played and their teams.
function careers(type, seasons) {
  const sk = new Map(), gk = new Map();
  const add = (m, r, s, keys) => {
    let x = m.get(r.player.id);
    if (!x) m.set(r.player.id, x = { player: r.player, teams: [], seasons: 0, ...Object.fromEntries(keys.map(k => [k, 0])) });
    Object.assign(x, { team: r.team, number: r.number, last: s });
    x.seasons++;
    for (const t of r.teams) if (!x.teams.some(y => y.id === t.id)) x.teams.push(t);
    for (const k of keys) x[k] += r[k] || 0;
  };
  for (const s of seasons) {
    const sp = seasonPlayers(s.id, type);
    for (const r of sp.skaters) add(sk, r, s, ['gp', 'g', 'a', 'pts', 'pim', 'ppg', 'gwg']);
    for (const r of sp.goalies) add(gk, r, s, ['gp', 'w', 'so', 'sa', 'ga', 'toi']);
  }
  // ties: fewer games first, then by name
  const order = (a, b) => a.gp - b.gp || a.player.last_name.localeCompare(b.player.last_name) || a.player.first_name.localeCompare(b.player.first_name);
  const sub = x => `${abbrs(x.teams)} · ${x.seasons} ${x.seasons === 1 ? 'season' : 'seasons'}`;
  return {
    skaters: [...sk.values()].sort(order).map(x => ({ ...x, sub: sub(x) })),
    goalies: [...gk.values()].sort(order).map(x => ({ ...x, sub: sub(x) })),
  };
}

// The longest run of wins each team had in a season's games (in order): Map team id → wins
function winStreaks(games) {
  const run = new Map(), most = new Map();
  for (const g of games) {
    if (g.home_score === g.away_score) { run.set(g.home_team_id, 0); run.set(g.away_team_id, 0); continue; }
    const [w, l] = g.home_score > g.away_score ? [g.home_team_id, g.away_team_id] : [g.away_team_id, g.home_team_id];
    run.set(w, (run.get(w) || 0) + 1);
    run.set(l, 0);
    most.set(w, Math.max(most.get(w) || 0, run.get(w)));
  }
  return most;
}

// The book for the regular season or the playoffs: { type, since, complete, career, season, game,
// team }, each a list of records with rows to show (empty ones left out).
function book(type = 'regular') {
  if (!TYPES.includes(type)) type = 'regular';
  return st.memo(`records:${type}`, () => {
    const seasons = seasonsInOrder();
    const players = st.playersMap(), teams = st.teamsMap().map;
    const C = careers(type, seasons);

    const career = [
      record('points', 'Points', valued(C.skaters, r => r.pts), { n: SHOW.career }),
      record('goals', 'Goals', valued(C.skaters, r => r.g), { n: SHOW.career }),
      record('assists', 'Assists', valued(C.skaters, r => r.a), { n: SHOW.career }),
      record('pim', 'Penalty minutes', valued(C.skaters, r => r.pim), { n: SHOW.career }),
      record('wins', 'Goalie wins', valued(C.goalies, r => r.w), { n: SHOW.career }),
      record('shutouts', 'Shutouts', valued(C.goalies, r => r.so), { n: SHOW.career }),
    ];

    // one season
    const sk = [], gk = [], teamSeasons = [], streaks = [], playoffWins = [], titles = new Map();
    const gameRows = { g: [], a: [], pts: [], sv: [], tg: [], margin: [] };
    for (const s of seasons) {
      const now = underway(s, type);
      const sp = seasonPlayers(s.id, type);
      for (const r of sp.skaters) sk.push({ ...r, season: s, now, sub: `${s.name} · ${abbrs(r.teams)}${soFar(now)}` });
      const min = type === 'regular' ? goalieMinGames(s.id) : Infinity;
      for (const r of sp.goalies) gk.push({ ...r, season: s, now, qualified: r.gp >= min, sub: `${s.name} · ${abbrs(r.teams)}${soFar(now)}` });

      // one game: everyone's line in every final game, in the order they were played
      const sd = st.seasonData(s.id, type), ridx = st.rosterIndex(s.id);
      for (const g of sd.games) {
        const an = sd.analyses.get(g.id);
        const line = new Map();
        const L = (pid, tid) => { let x = line.get(pid); if (!x) line.set(pid, x = { pid, tid, g: 0, a: 0 }); return x; };
        for (const gl of an.goals) {
          if (gl.player_id) L(gl.player_id, gl.team_id).g++;
          for (const aid of [gl.assist1_id, gl.assist2_id]) if (aid) L(aid, gl.team_id).a++;
        }
        const base = (pid, tid) => {
          const home = tid === g.home_team_id, ro = ridx.get(`${tid}:${pid}`);
          return { player: players.get(pid), team: teams.get(tid), number: ro ? ro.number : '', game: g, season: s, sub: `${versus(home, teams.get(home ? g.away_team_id : g.home_team_id))} · ${day(g)}` };
        };
        for (const x of line.values()) {
          if (!players.get(x.pid) || !teams.get(x.tid)) continue;
          const b = base(x.pid, x.tid);
          if (x.g) gameRows.g.push({ ...b, v: x.g });
          if (x.a) gameRows.a.push({ ...b, v: x.a });
          gameRows.pts.push({ ...b, v: x.g + x.a });
        }
        for (const gr of an.goalies) if (gr.sa > 0 && players.get(gr.player_id) && teams.get(gr.team_id)) gameRows.sv.push({ ...base(gr.player_id, gr.team_id), v: gr.sa - gr.ga });
        for (const [tid, opp, gf, ga] of [[g.home_team_id, g.away_team_id, g.home_score, g.away_score], [g.away_team_id, g.home_team_id, g.away_score, g.home_score]]) {
          const t = teams.get(tid);
          if (!t) continue;
          const b = { team: t, game: g, season: s, sub: `${versus(tid === g.home_team_id, teams.get(opp))} · ${day(g)} · ${gf}-${ga}${g.final_type && g.final_type !== 'REG' ? ' ' + g.final_type : ''}` };
          if (gf) gameRows.tg.push({ ...b, v: gf });
          if (gf > ga) gameRows.margin.push({ ...b, v: gf - ga });
        }
      }

      // teams
      if (type === 'regular') {
        const done = !now;
        for (const r of st.standings(s.id).rows) {
          if (!r.gp) continue;
          const rec = `${r.w}-${r.l}-${r.otl + r.sol}${r.t ? '-' + r.t : ''}`;
          teamSeasons.push({ team: r.team, season: s, now, done, pts: r.pts, w: r.w, gf: r.gf, ga: r.ga, sub: `${s.name} · ${rec}${soFar(now)}` });
        }
        for (const [tid, n] of winStreaks(sd.games)) if (teams.get(tid)) streaks.push({ team: teams.get(tid), season: s, now, v: n, sub: `${s.name}${soFar(now)}` });
      } else {
        const wins = new Map();
        for (const g of sd.games) if (g.home_score !== g.away_score) { const w = g.home_score > g.away_score ? g.home_team_id : g.away_team_id; wins.set(w, (wins.get(w) || 0) + 1); }
        for (const [tid, n] of wins) if (teams.get(tid)) playoffWins.push({ team: teams.get(tid), season: s, now, v: n, sub: `${s.name}${soFar(now)}` });
        const champ = require('./playoffs').champion(s.id);
        if (champ) {
          const x = titles.get(champ.id) || { team: champ, v: 0, seasons: [] };
          x.v++; x.seasons.push(s); x.at = seasons.indexOf(s);
          titles.set(champ.id, x);
        }
      }
    }

    const n = SHOW.season;
    const gq = gk.filter(r => r.qualified);
    const season = [
      record('goals', 'Goals', valued(sk, r => r.g), { n }),
      record('assists', 'Assists', valued(sk, r => r.a), { n }),
      record('points', 'Points', valued(sk, r => r.pts), { n }),
      record('ppg', 'Power-play goals', valued(sk, r => r.ppg), { n }),
      record('shg', 'Short-handed goals', valued(sk, r => r.shg), { n }),
      record('pm', 'Plus/minus', valued(sk, r => r.pm), { n, show: 'pm' }),
      record('pim', 'Penalty minutes', valued(sk, r => r.pim), { n }),
      record('wins', 'Goalie wins', valued(gk, r => r.w), { n }),
      record('shutouts', 'Shutouts', valued(gk, r => r.so), { n }),
      ...(type === 'regular' ? [
        record('gaa', 'Goals-against average', valued(gq, r => (r.gaa == null ? null : Math.round(r.gaa * 100) / 100), true), { n, low: true, show: 'gaa', note: `At least ${Math.round(GOALIE_SHARE * 100)}% of the season's games` }),
        record('svp', 'Save percentage', valued(gq, r => (r.svp == null ? null : Math.round(r.svp * 1000) / 1000), true), { n, show: 'svp', note: `At least ${Math.round(GOALIE_SHARE * 100)}% of the season's games` }),
      ] : []),
    ];

    const m = SHOW.game;
    const game = [
      record('goals', 'Goals', gameRows.g, { n: m }),
      record('assists', 'Assists', gameRows.a, { n: m }),
      record('points', 'Points', valued(gameRows.pts, r => r.v), { n: m }),
      record('saves', 'Saves', valued(gameRows.sv, r => r.v), { n: m }),
      record('teamgoals', 'Goals by a team', gameRows.tg, { n: m, who: 'team' }),
      record('margin', 'Biggest win', gameRows.margin, { n: m, who: 'team', note: 'Goal difference' }),
    ];

    const t = SHOW.team;
    const team = type === 'regular' ? [
      record('pts', 'Points', valued(teamSeasons, r => r.pts), { n: t, who: 'team' }),
      record('w', 'Wins', valued(teamSeasons, r => r.w), { n: t, who: 'team' }),
      record('gf', 'Goals for', valued(teamSeasons, r => r.gf), { n: t, who: 'team' }),
      record('ga', 'Fewest goals against', valued(teamSeasons.filter(r => r.done), r => r.ga, true), { n: t, who: 'team', low: true, note: 'Whole seasons only' }),
      record('streak', 'Longest winning streak', streaks, { n: t, who: 'team' }),
    ] : [
      // championships: ties go to whoever got to that many first
      record('titles', 'Championships', [...titles.values()].sort((a, b) => a.at - b.at)
        .map(x => ({ ...x, sub: x.seasons.map(s => s.name).join(', ') })), { n: t, who: 'team' }),
      record('pw', 'Playoff wins in one year', playoffWins, { n: t, who: 'team' }),
    ];

    const keep = list => list.filter(r => r.rows.length);
    const since = firstSeason();
    return {
      type, since, complete: getSettings().history_complete === '1',
      career: keep(career), season: keep(season), game: keep(game), team: keep(team),
    };
  }, version());
}

module.exports = { TYPES, GOALIE_SHARE, book, best, seasonPlayers, goalieMinGames, seasonLength, underway, firstSeason, seasonsInOrder, version };
