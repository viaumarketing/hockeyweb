'use strict';
// Demo simulator (enabled with DEMO_SIMULATOR=1, e.g. `npm run demo`).
// Plays today's games like a scorekeeper would: starts them at puck drop, runs the clock,
// records shots, goals, penalties, handles intermissions, overtime and shootouts, then
// makes them final. Everything goes through the same game operations as the real console,
// so the live website, team sites, widgets and API all update exactly as in a real game.
// DEMO_SPEED=10 makes games run ten times faster.

const { all, get, inSeason } = require('../db');
const games = require('./games');
const fmt = require('./format');
const { getSettings, currentSeason } = require('./settings');

const TICK_MS = 4000;
const SPEED = Math.max(1, Math.min(120, Number(process.env.DEMO_SPEED) || 1));
const INTERMISSION_MS = 90000 / SPEED;

const intermissionSince = new Map();
const lastPenalty = new Map();
let timer = null;

const rand = () => Math.random();
const pick = arr => arr[Math.floor(rand() * arr.length)];

function skaters(g, teamId) {
  return all(`SELECT p.id, p.position FROM game_lineups l JOIN players p ON p.id = l.player_id
    WHERE l.game_id = ? AND l.team_id = ? AND p.position != 'G'`, g.id, teamId);
}
function weighted(players, wf) {
  const total = players.reduce((n, p) => n + wf(p), 0);
  let r = rand() * total;
  for (const p of players) { r -= wf(p); if (r <= 0) return p; }
  return players[players.length - 1];
}

// a shot by a random skater (forwards shoot more)
function shooter(g, teamId) {
  const sk = skaters(g, teamId);
  return sk.length ? weighted(sk, p => (p.position === 'D' ? 0.55 : 1)) : null;
}
// five skaters on the ice: the players involved plus teammates
function fiveOnIce(sk, must, n = 5) {
  const out = new Set(must.filter(Boolean));
  const d = sk.filter(p => p.position === 'D'), f = sk.filter(p => p.position !== 'D');
  while (d.filter(p => out.has(p.id)).length < 2 && d.some(p => !out.has(p.id))) out.add(pick(d.filter(p => !out.has(p.id))).id);
  while (out.size < n && f.some(p => !out.has(p.id))) out.add(pick(f.filter(p => !out.has(p.id))).id);
  return [...out].slice(0, 6);
}

function scoreGoal(g, teamId, elapsed) {
  const sk = skaters(g, teamId);
  if (!sk.length) return;
  const scorer = weighted(sk, p => (p.position === 'D' ? 1 : 2.6));
  const rest = sk.filter(p => p.id !== scorer.id);
  const a1 = rest.length && rand() < 0.86 ? weighted(rest, p => (p.position === 'D' ? 1.4 : 2)) : null;
  const rest2 = rest.filter(p => !a1 || p.id !== a1.id);
  const a2 = a1 && rest2.length && rand() < 0.68 ? weighted(rest2, p => (p.position === 'D' ? 1.5 : 1.7)) : null;
  const lp = lastPenalty.get(g.id);
  const onPP = lp && lp.teamId !== teamId && lp.period === g.period && elapsed - lp.elapsed >= 0 && elapsed - lp.elapsed < 120;
  const strength = onPP && rand() < 0.5 ? 'PP' : 'EV';
  if (strength === 'PP') lastPenalty.delete(g.id);
  const oppId = teamId === g.home_team_id ? g.away_team_id : g.home_team_id;
  games.addEvent(g.id, {
    type: 'goal', team_id: teamId, period: g.period, elapsed, player_id: scorer.id,
    assist1_id: a1 ? a1.id : null, assist2_id: a2 ? a2.id : null, strength, add_shot: true,
    on_ice_for: fiveOnIce(sk, [scorer.id, a1 && a1.id, a2 && a2.id]),
    on_ice_against: fiveOnIce(skaters(g, oppId), [], strength === 'PP' ? 4 : 5),
  });
}

const INFRACTIONS = ['Tripping', 'Hooking', 'Slashing', 'Interference', 'Holding', 'Roughing', 'High-Sticking', 'Cross-Checking', 'Boarding', 'Delay of Game'];
// Mostly minors from the league's own infraction list; the length comes from the infraction.
function simInfraction() {
  const list = require('./penalties').types({ activeOnly: true }).filter(t => t.cls && t.cls.active);
  const majors = list.filter(t => t.cls.minutes === 5);
  const minors = list.filter(t => t.cls.power_play && t.cls.minutes <= 2);
  if (majors.length && rand() < 0.07) return { infraction: pick(majors).name };
  if (minors.length) return { infraction: pick(minors).name };
  return { infraction: pick(INFRACTIONS), pim: rand() < 0.93 ? 2 : 5 };
}
function takePenalty(g, teamId, elapsed) {
  const sk = skaters(g, teamId);
  if (!sk.length) return;
  const p = pick(sk);
  games.addEvent(g.id, { type: 'penalty', team_id: teamId, period: g.period, elapsed, player_id: p.id, ...simInfraction() });
  lastPenalty.set(g.id, { teamId, period: g.period, elapsed });
}

function finish(g, type) {
  if (type === 'SO') {
    const winner = rand() < 0.5 ? g.home_team_id : g.away_team_id;
    games.finalize(g.id, 'SO', winner);
  } else {
    games.finalize(g.id, type);
  }
  // three stars from the game's scorers
  const scorers = all(`SELECT player_id, COUNT(*) AS n FROM game_events WHERE game_id = ? AND type = 'goal' AND player_id IS NOT NULL
    GROUP BY player_id ORDER BY n DESC, MAX(elapsed) DESC LIMIT 3`, g.id).map(r => r.player_id);
  const goalies = all("SELECT DISTINCT player_id FROM game_events WHERE game_id = ? AND type = 'goalie' AND player_id IS NOT NULL", g.id).map(r => r.player_id);
  const stars = [...new Set([...scorers.slice(0, 2), ...goalies.slice(0, 1), ...scorers.slice(2)])].slice(0, 3);
  games.setMeta(g.id, { star1_id: stars[0] || null, star2_id: stars[1] || null, star3_id: stars[2] || null });
  // time on ice, as a scorekeeper would paste it in after the game
  const fin = games.getGame(g.id);
  const sec = fmt.periodLengthSec(1, fin.game_type, getSettings()) * 3 + (fin.period > 3 ? fmt.periodLengthSec(4, fin.game_type, getSettings()) : 0);
  for (const teamId of [g.home_team_id, g.away_team_id]) {
    const sk = skaters(g, teamId);
    for (const grp of [sk.filter(p => p.position === 'D'), sk.filter(p => p.position !== 'D')]) {
      const slots = grp[0] && grp[0].position === 'D' ? 2 : 3;
      const w = grp.map(() => 0.6 + rand() * 0.8);
      const sum = w.reduce((a, b) => a + b, 0) || 1;
      grp.forEach((p, i) => games.setPlayerStats(g.id, p.id, { toi: Math.round(sec * slots * w[i] / sum) }));
    }
  }
  // the game sheet, signed at the bench: a coach of each team, then the referee, which makes the result official
  const off = require('./officials');
  const ref = off.crew(g.id).find(o => o.crew_role === 'referee');
  if (ref) {
    for (const [side, tid] of [['away', g.away_team_id], ['home', g.home_team_id]]) {
      const coach = get("SELECT id, name FROM staff WHERE team_id = ? ORDER BY role = 'Head Coach' DESC, sort_order, id LIMIT 1", tid);
      if (coach) off.sign(g.id, { side, staff_id: coach.id, signature: off.scribble(coach.name) });
    }
    off.sign(g.id, { side: 'referee', official_id: ref.id, signature: off.scribble(ref.name) });
  }
  intermissionSince.delete(g.id);
  lastPenalty.delete(g.id);
}

function advance(g, s) {
  const len = fmt.periodLengthSec(g.period || 1, g.game_type, s);
  const rem = fmt.clockRemaining(g);
  if (g.intermission) {
    if (!intermissionSince.has(g.id)) intermissionSince.set(g.id, Date.now());
    if (Date.now() - intermissionSince.get(g.id) < INTERMISSION_MS) return;
    intermissionSince.delete(g.id);
    const tied = g.home_score === g.away_score;
    if (g.period >= 3 && !tied) return finish(g, g.period >= 4 ? 'OT' : 'REG');
    if (g.period >= 4 && g.game_type !== 'playoff') return finish(g, 'SO');
    games.clock(g.id, 'next-period');
    games.clock(g.id, 'start');
    return;
  }
  if (!g.clock_running) {
    if (rem == null || rem > 0) games.clock(g.id, 'start');
    else games.clock(g.id, 'end-period');
    return;
  }
  if (rem <= 0) { games.clock(g.id, 'end-period'); return; }
  const step = (TICK_MS / 1000) * SPEED;
  if (SPEED > 1) games.clock(g.id, 'set', Math.max(0, Math.round(rem - (step - TICK_MS / 1000))));
  const elapsed = Math.max(0, Math.min(len, len - rem));
  const k = step / 1200; // fraction of a 20-minute period that passed this tick
  for (const teamId of [g.home_team_id, g.away_team_id]) {
    const home = teamId === g.home_team_id;
    if (rand() < 31 / 3 * k * (home ? 1.06 : 0.96)) { const sh = shooter(g, teamId); games.adjustShots(g.id, teamId, g.period, 1, sh ? sh.id : undefined); }
    if (rand() < 4.5 / 3 * k) takePenalty(g, teamId, elapsed);
    if (rand() < 3.1 / 3 * k * (home ? 1.08 : 0.94)) {
      scoreGoal(g, teamId, elapsed);
      if (g.period >= 4) return finish(games.getGame(g.id), 'OT'); // sudden death
      return;
    }
  }
}

const notFinal = id => () => (get('SELECT status FROM games WHERE id = ?', id) || {}).status !== 'final';

function step() {
  const s = getSettings();
  const season = currentSeason();
  if (!season) return;
  const today = fmt.todayISO(s.timezone);
  const nowMin = fmt.nowMinutes(s.timezone);
  for (const g of all("SELECT * FROM games WHERE season_id = ? AND date = ? AND status = 'scheduled' AND time IS NOT NULL", season.id, today)) {
    const [h, m] = g.time.split(':').map(Number);
    const start = h * 60 + m;
    if (nowMin >= start && nowMin - start < 150) {
      inSeason(g.season_id, () => { games.startGame(g.id); games.clock(g.id, 'start'); }, notFinal(g.id));
    }
  }
  // like a scorekeeper's console: cached stats stay, other seasons' always, this season's until a game is final
  for (const g of all("SELECT * FROM games WHERE status = 'live'")) {
    try { inSeason(g.season_id, () => advance(g, s), notFinal(g.id)); } catch (e) { console.error('[simulator]', g.id, e.message); }
  }
}

function start() {
  if (timer) return;
  console.log(`[simulator] demo games running at ${SPEED}x speed`);
  timer = setInterval(() => { try { step(); } catch (e) { console.error('[simulator]', e.message); } }, TICK_MS);
  timer.unref();
  setTimeout(step, 1500).unref();
}
function stop() { clearInterval(timer); timer = null; }

module.exports = { start, stop, step };
