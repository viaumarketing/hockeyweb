'use strict';
// Milestones: a player's first goal, 50th point or 25th win, and the big nights (a hat trick, a
// five-point game), found as they happen, so the game page shows them while the game is on.
//
// Career totals count the final games on this site, the regular season and the playoffs apart
// (exhibition games have none). Unless the league says the site has every game it has played
// (setting history_complete), career milestones are only for players who weren't with the league
// in the site's first season: the site doesn't have the start of the others' careers. A big night
// is a big night for anyone.

const { all, get, seasonVersion } = require('../db');
const st = require('./stats');
const fmt = require('./format');
const { getSettings } = require('./settings');
const records = require('./records');

const TYPES = ['regular', 'playoff'];
// The career totals that are milestones: the first one (when first), then every `every`.
const STEPS = {
  regular: { goals: { first: true, every: 25 }, assists: { every: 50 }, points: { first: true, every: 50 }, gp: { every: 100 }, wins: { first: true, every: 25 }, shutouts: { first: true, every: 5 } },
  playoff: { goals: { first: true, every: 10 }, assists: { every: 25 }, points: { first: true, every: 25 }, gp: { every: 50 }, wins: { first: true, every: 10 }, shutouts: { first: true, every: 5 } },
};
// The big nights: this many goals (a hat trick and up), or this many points.
const NIGHT = { goals: 3, points: 5 };
const isStep = (n, s) => (n === 1 ? !!s.first : n % s.every === 0);

// games in the order they were played
const order = g => `${g.date}|${g.time || ''}|${String(g.id).padStart(10, '0')}`;

// Every final game of a type, in the order played, with what happened in it.
function timeline(type) {
  return st.memo(`ms:timeline:${type}`, () => {
    const list = [];
    for (const s of records.seasonsInOrder()) {
      const sd = st.seasonData(s.id, type);
      for (const g of sd.games) list.push({ g, key: order(g), an: sd.analyses.get(g.id), lu: sd.luBy.get(g.id) || [], ev: sd.evBy.get(g.id) || [] });
    }
    return list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }, records.version());
}

// Who career milestones are for: a test pid → boolean. Everyone when the league has said the site
// has all its games; otherwise everyone but the players who were with the league in the site's
// first season (on a roster, in a lineup or on the score sheet).
function eligibility() {
  return st.memo('ms:eligible', () => {
    const first = getSettings().history_complete === '1' ? null : records.firstSeason();
    if (!first) return () => true;
    const before = new Set(all(`SELECT player_id AS p FROM roster WHERE season_id = ?
      UNION SELECT l.player_id FROM game_lineups l JOIN games g ON g.id = l.game_id WHERE g.season_id = ?
      UNION SELECT e.player_id FROM game_events e JOIN games g ON g.id = e.game_id WHERE g.season_id = ? AND e.player_id IS NOT NULL
      UNION SELECT e.assist1_id FROM game_events e JOIN games g ON g.id = e.game_id WHERE g.season_id = ? AND e.assist1_id IS NOT NULL
      UNION SELECT e.assist2_id FROM game_events e JOIN games g ON g.id = e.game_id WHERE g.season_id = ? AND e.assist2_id IS NOT NULL`,
    first.id, first.id, first.id, first.id, first.id).map(r => r.p));
    return pid => !before.has(pid);
  }, records.version());
}

// What a game's players reached in it. tot holds everyone's career totals before the game and is
// brought up to date as the game goes. Returns, in the order they happened:
// [{ kind: 'career' | 'night', stat, n, player_id, team_id, period, elapsed, goal_id }] (period 0:
// the game itself, as for a 100th game or a win). A big night is there at each step (the hat trick
// at the third goal, then the four-goal game at the fourth): collapse() keeps the biggest.
function detect(x, tot, type, eligible) {
  const S = STEPS[type], out = [];
  const T = pid => { let t = tot.get(pid); if (!t) tot.set(pid, t = { gp: 0, g: 0, a: 0, pts: 0, w: 0, so: 0 }); return t; };
  const career = (pid, tid, stat, n, at) => {
    if (isStep(n, S[stat]) && eligible(pid)) out.push({ kind: 'career', stat, n, player_id: pid, team_id: tid, ...at });
  };
  const night = (pid, tid, stat, n, at) => { if (n >= NIGHT[stat]) out.push({ kind: 'night', stat, n, player_id: pid, team_id: tid, ...at }); };
  const players = st.playersMap();
  const { g, an } = x;
  const start = { period: 0, elapsed: 0 };

  // who played: skaters in the lineup or on the score sheet; goalies who were in net
  const played = new Map();
  for (const l of x.lu) played.set(l.player_id, l.team_id);
  for (const gl of an.goals) for (const pid of [gl.player_id, gl.assist1_id, gl.assist2_id]) if (pid) played.set(pid, gl.team_id);
  for (const e of x.ev) if (e.type === 'penalty' && e.player_id) played.set(e.player_id, e.team_id);
  const inNet = new Map(an.goalies.filter(r => r.toi > 0).map(r => [r.player_id, r.team_id]));
  for (const [pid, tid] of played) if ((players.get(pid) || {}).position === 'G' && !inNet.has(pid)) played.delete(pid);
  for (const [pid, tid] of inNet) played.set(pid, tid);
  for (const [pid, tid] of played) career(pid, tid, 'gp', ++T(pid).gp, start);

  const tonight = new Map();
  const N = pid => { let t = tonight.get(pid); if (!t) tonight.set(pid, t = { g: 0, pts: 0 }); return t; };
  for (const gl of an.goals) {
    const at = { period: gl.period, elapsed: gl.elapsed, goal_id: gl.id };
    if (gl.player_id) {
      const t = T(gl.player_id), nt = N(gl.player_id);
      t.g++; t.pts++; nt.g++; nt.pts++;
      career(gl.player_id, gl.team_id, 'goals', t.g, at);
      if (t.pts > 1 || t.g !== 1) career(gl.player_id, gl.team_id, 'points', t.pts, at);   // a first goal is the first point too: told once
      night(gl.player_id, gl.team_id, 'goals', nt.g, at);
      night(gl.player_id, gl.team_id, 'points', nt.pts, at);
    }
    for (const aid of [gl.assist1_id, gl.assist2_id]) {
      if (!aid) continue;
      const t = T(aid), nt = N(aid);
      t.a++; t.pts++; nt.pts++;
      career(aid, gl.team_id, 'assists', t.a, at);
      career(aid, gl.team_id, 'points', t.pts, at);
      night(aid, gl.team_id, 'points', nt.pts, at);
    }
  }

  // the goalies, once the game is over
  if (g.status === 'final') {
    const end = { period: 0, elapsed: 0, end: true };
    for (const r of an.goalies) {
      if (r.decision === 'W') career(r.player_id, r.team_id, 'wins', ++T(r.player_id).w, end);
      if (r.so) career(r.player_id, r.team_id, 'shutouts', ++T(r.player_id).so, end);
    }
  }
  return out;
}

// Every final game's milestones: { byGame: Map game id → list, games: Map id → game, tot, last }.
function pass(type) {
  return st.memo(`ms:pass:${type}`, () => {
    const tl = timeline(type), eligible = eligibility(), tot = new Map();
    const byGame = new Map(), games = new Map();
    for (const x of tl) {
      const list = detect(x, tot, type, eligible);
      games.set(x.g.id, x.g);
      if (list.length) byGame.set(x.g.id, list);
    }
    return { byGame, games, tot, last: tl.length ? tl[tl.length - 1].key : '' };
  }, records.version());
}

const copyTotals = tot => new Map([...tot].map(([k, v]) => [k, { ...v }]));

// A game being played: career totals from the final games before it, then what happened so far.
function liveMilestones(g, type) {
  return st.memo(`ms:live:${g.id}`, () => {
    const p = pass(type), key = order(g);
    let tot;
    if (key > p.last) tot = copyTotals(p.tot);
    else {
      tot = new Map();   // a game played before others already final: count up to it
      for (const x of timeline(type)) { if (x.key >= key) break; detect(x, tot, type, () => false); }
    }
    const ev = all('SELECT * FROM game_events WHERE game_id = ? ORDER BY period, elapsed, id', g.id);
    const an = st.analyzeGame(g, ev, all('SELECT * FROM game_shots WHERE game_id = ?', g.id), getSettings());
    return detect({ g, an, ev, lu: all('SELECT * FROM game_lineups WHERE game_id = ?', g.id) }, tot, type, eligibility());
  }, `${records.version()}|${seasonVersion(g.season_id)}|${g.status}|${g.home_score}-${g.away_score}`);
}

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const NOUN = { goals: 'goal', assists: 'assist', points: 'point', gp: 'game', wins: 'win', shutouts: 'shutout' };
// "Hat trick", "Five-point game", "First career goal", "50th career point", "10th career playoff goal"
function label(m, type) {
  if (m.kind === 'night') {
    if (m.stat === 'goals' && m.n === 3) return 'Hat trick';
    return `${WORDS[m.n] || m.n}-${m.stat === 'goals' ? 'goal' : 'point'} game`;
  }
  if (m.n === 1) return `First ${type === 'playoff' ? 'playoff' : 'career'} ${NOUN[m.stat]}`;
  return `${fmt.ordinal(m.n)} career ${type === 'playoff' ? 'playoff ' : ''}${NOUN[m.stat]}`;
}

// ready to show: the player and team, the words, and when in the game ("2nd 12:34")
function decorate(list, g, type) {
  const players = st.playersMap(), teams = st.teamsMap().map;
  return list.map(m => {
    const p = players.get(m.player_id);
    if (!p) return null;
    return {
      ...m, type, label: label(m, type), game: g, team: teams.get(m.team_id) || null,
      player: { id: p.id, first: p.first_name, last: p.last_name, name: `${p.first_name} ${p.last_name}`, photo: p.photo_url },
      time: m.period ? `${fmt.periodLabel(m.period, g.game_type)} ${fmt.mmss(m.elapsed)}` : '',
    };
  }).filter(Boolean);
}

// A big night told once, at its biggest: a fourth goal makes the hat trick a four-goal game.
function collapse(list) {
  const last = new Map();
  list.forEach((m, i) => { if (m.kind === 'night') last.set(`${m.player_id}:${m.stat}`, i); });
  return list.filter((m, i) => m.kind !== 'night' || last.get(`${m.player_id}:${m.stat}`) === i);
}

// A game's milestones, in the order they happened, each big night at every step (see collapse);
// none for a game not started, or an exhibition.
function forGame(gameOrId) {
  const g = gameOrId && typeof gameOrId === 'object' ? gameOrId : get('SELECT * FROM games WHERE id = ?', Number(gameOrId));
  if (!g || !TYPES.includes(g.game_type) || !['live', 'final'].includes(g.status)) return [];
  const list = g.status === 'final' ? pass(g.game_type).byGame.get(g.id) || [] : liveMilestones(g, g.game_type);
  return decorate(list, g, g.game_type);
}

// The milestones of the final games, newest first (by game, then the latest in a game first): at
// most n, and only one player's when pid is given.
function every(pid, n = Infinity) {
  const games = [];
  for (const type of TYPES) {
    const p = pass(type);
    for (const [gid, list] of p.byGame) {
      const mine = pid ? list.filter(m => m.player_id === pid) : list;
      if (mine.length) games.push({ g: p.games.get(gid), type, list: collapse(mine) });
    }
  }
  games.sort((a, b) => (order(a.g) < order(b.g) ? 1 : -1));
  const out = [];
  for (const x of games) {
    for (const m of decorate(x.list, x.g, x.type).reverse()) { out.push(m); if (out.length >= n) return out; }
  }
  return out;
}
const latest = (n = 8) => every(null, n);
const forPlayer = (pid, n) => every(Number(pid), n);

module.exports = { STEPS, NIGHT, TYPES, forGame, collapse, latest, forPlayer, label, detect };
