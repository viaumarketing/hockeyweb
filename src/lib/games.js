'use strict';
// Game operations used by the scorekeeper console, admin forms, seed and demo simulator.
// Every mutation re-computes the score and pushes a live update.

const { all, get, run, tx, insert, update } = require('../db');
const { getSettings } = require('./settings');
const { periodLengthSec, clockRemaining } = require('./format');
const live = require('./live');

const EVENT_TYPES = ['goal', 'penalty', 'goalie'];
const STRENGTHS = ['EV', 'PP', 'SH', 'EN', 'PS'];

function getGame(id) {
  const g = get('SELECT * FROM games WHERE id = ?', Number(id));
  if (!g) { const e = new Error('Game not found'); e.status = 404; throw e; }
  return g;
}

function touch(gameId) {
  run("UPDATE games SET updated_at = datetime('now') WHERE id = ?", gameId);
}

function recomputeScore(gameId) {
  const g = getGame(gameId);
  const c = id => get("SELECT COUNT(*) AS n FROM game_events WHERE game_id = ? AND type = 'goal' AND team_id = ?", gameId, id).n;
  let hs = c(g.home_team_id), as = c(g.away_team_id);
  if (g.final_type === 'SO' && g.so_winner_team_id) {
    if (g.so_winner_team_id === g.home_team_id) hs++; else if (g.so_winner_team_id === g.away_team_id) as++;
  }
  run('UPDATE games SET home_score = ?, away_score = ? WHERE id = ?', hs, as, gameId);
}

function clean(v) { return v === '' || v === undefined || v === null ? null : v; }
function intOrNull(v) { v = clean(v); return v == null ? null : Number(v); }

function validateEvent(g, d) {
  const type = String(d.type || '');
  if (!EVENT_TYPES.includes(type)) throw badReq('Unknown event type');
  const teamId = Number(d.team_id);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  const period = Math.max(1, Math.min(12, Number(d.period) || 1));
  const elapsed = Math.max(0, Math.min(60 * 60, Number(d.elapsed) || 0));
  const ev = { type, team_id: teamId, period, elapsed, player_id: intOrNull(d.player_id), note: clean(d.note) };
  if (type === 'goal') {
    ev.assist1_id = intOrNull(d.assist1_id);
    ev.assist2_id = intOrNull(d.assist2_id);
    if (!ev.assist1_id && ev.assist2_id) { ev.assist1_id = ev.assist2_id; ev.assist2_id = null; }
    if (ev.player_id && (ev.player_id === ev.assist1_id || ev.player_id === ev.assist2_id)) throw badReq('Scorer cannot also get an assist');
    if (ev.assist1_id && ev.assist1_id === ev.assist2_id) throw badReq('Assists must be different players');
    ev.strength = STRENGTHS.includes(d.strength) ? d.strength : 'EV';
    ev.pim = null; ev.infraction = null;
  } else if (type === 'penalty') {
    ev.pim = Math.max(0, Math.min(25, Number(d.pim) || 2));
    ev.infraction = clean(d.infraction) || 'Penalty';
    ev.assist1_id = null; ev.assist2_id = null; ev.strength = null;
  } else {
    ev.assist1_id = null; ev.assist2_id = null; ev.strength = null; ev.pim = null; ev.infraction = null;
  }
  return ev;
}

function badReq(msg) { const e = new Error(msg); e.status = 400; return e; }

function addEvent(gameId, d) {
  const g = getGame(gameId);
  const ev = validateEvent(g, d);
  const id = tx(() => {
    const newId = insert('game_events', { game_id: g.id, ...ev });
    if (ev.type === 'goal') recomputeScore(g.id);
    touch(g.id);
    return newId;
  });
  live.publish(g.id, ev.type === 'goal' ? { kind: 'goal', team_id: ev.team_id } : { kind: ev.type });
  return id;
}

function updateEvent(gameId, eventId, d) {
  const g = getGame(gameId);
  const existing = get('SELECT * FROM game_events WHERE id = ? AND game_id = ?', Number(eventId), g.id);
  if (!existing) throw badReq('Event not found');
  const ev = validateEvent(g, { ...existing, ...d, type: existing.type });
  tx(() => {
    update('game_events', existing.id, ev);
    recomputeScore(g.id);
    touch(g.id);
  });
  live.publish(g.id);
}

function deleteEvent(gameId, eventId) {
  const g = getGame(gameId);
  tx(() => {
    run('DELETE FROM game_events WHERE id = ? AND game_id = ?', Number(eventId), g.id);
    recomputeScore(g.id);
    touch(g.id);
  });
  live.publish(g.id);
}

function setShots(gameId, teamId, period, shots) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  period = Math.max(1, Math.min(12, Number(period) || 1));
  shots = Math.max(0, Math.min(200, Number(shots) || 0));
  run(`INSERT INTO game_shots (game_id, team_id, period, shots) VALUES (?, ?, ?, ?)
    ON CONFLICT(game_id, team_id, period) DO UPDATE SET shots = excluded.shots`, g.id, teamId, period, shots);
  touch(g.id);
  live.publish(g.id);
}

function adjustShots(gameId, teamId, period, delta) {
  const row = get('SELECT shots FROM game_shots WHERE game_id = ? AND team_id = ? AND period = ?', Number(gameId), Number(teamId), Number(period));
  setShots(gameId, teamId, period, Math.max(0, (row ? row.shots : 0) + Number(delta)));
}

function ensureLineups(gameId) {
  const g = getGame(gameId);
  for (const tid of [g.home_team_id, g.away_team_id]) {
    const has = get('SELECT COUNT(*) AS n FROM game_lineups WHERE game_id = ? AND team_id = ?', g.id, tid).n;
    if (has) continue;
    const players = all("SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active'", g.season_id, tid);
    for (const p of players) run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, tid, p.player_id);
  }
}

function setLineup(gameId, teamId, playerIds) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  tx(() => {
    run('DELETE FROM game_lineups WHERE game_id = ? AND team_id = ?', g.id, teamId);
    for (const pid of new Set(playerIds.map(Number).filter(Boolean))) {
      run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, teamId, pid);
    }
    touch(g.id);
  });
}

function defaultStarter(g, teamId) {
  // the goalie with the most starts this season, otherwise the first roster goalie
  const r = get(`SELECT r.player_id FROM roster r JOIN players p ON p.id = r.player_id
    LEFT JOIN (SELECT e.player_id, COUNT(*) AS n FROM game_events e JOIN games gg ON gg.id = e.game_id
               WHERE e.type = 'goalie' AND gg.season_id = ? AND e.team_id = ? GROUP BY e.player_id) st ON st.player_id = r.player_id
    WHERE r.season_id = ? AND r.team_id = ? AND p.position = 'G' AND r.status = 'active'
    ORDER BY COALESCE(st.n, 0) DESC, CAST(r.number AS INTEGER) LIMIT 1`, g.season_id, teamId, g.season_id, teamId);
  return r ? r.player_id : null;
}

function setStarter(gameId, teamId, playerId) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  const first = get("SELECT * FROM game_events WHERE game_id = ? AND team_id = ? AND type = 'goalie' ORDER BY period, elapsed, id LIMIT 1", g.id, teamId);
  if (first && first.period === 1 && first.elapsed === 0) {
    run('UPDATE game_events SET player_id = ? WHERE id = ?', intOrNull(playerId), first.id);
  } else {
    insert('game_events', { game_id: g.id, type: 'goalie', team_id: teamId, period: 1, elapsed: 0, player_id: intOrNull(playerId) });
  }
  touch(g.id);
  live.publish(g.id);
}

function startGame(gameId) {
  const g = getGame(gameId);
  const s = getSettings();
  tx(() => {
    run(`UPDATE games SET status = 'live', period = 1, intermission = 0, clock_remaining = ?, clock_running = 0, clock_set_at = ?,
      final_type = NULL, so_winner_team_id = NULL WHERE id = ?`, periodLengthSec(1, g.game_type, s), Date.now(), g.id);
    ensureLineups(g.id);
    for (const tid of [g.home_team_id, g.away_team_id]) {
      const has = get("SELECT COUNT(*) AS n FROM game_events WHERE game_id = ? AND team_id = ? AND type = 'goalie'", g.id, tid).n;
      if (!has) {
        const starter = defaultStarter(g, tid);
        if (starter) insert('game_events', { game_id: g.id, type: 'goalie', team_id: tid, period: 1, elapsed: 0, player_id: starter });
      }
    }
    touch(g.id);
  });
  live.publish(g.id, { kind: 'start' });
}

function clock(gameId, action, value) {
  const g = getGame(gameId);
  const s = getSettings();
  const now = Date.now();
  const rem = clockRemaining(g, now);
  const len = periodLengthSec(g.period || 1, g.game_type, s);
  switch (action) {
    case 'start':
      if (g.status !== 'live') throw badReq('Start the game first');
      run('UPDATE games SET clock_remaining = ?, clock_running = 1, clock_set_at = ?, intermission = 0 WHERE id = ?', rem == null ? len : rem, now, g.id);
      break;
    case 'stop':
      run('UPDATE games SET clock_remaining = ?, clock_running = 0, clock_set_at = ? WHERE id = ?', rem == null ? len : rem, now, g.id);
      break;
    case 'set': {
      const v = Math.max(0, Math.min(len, Number(value) || 0));
      run('UPDATE games SET clock_remaining = ?, clock_set_at = ? WHERE id = ?', v, now, g.id);
      break;
    }
    case 'end-period':
      run('UPDATE games SET clock_remaining = 0, clock_running = 0, clock_set_at = ?, intermission = 1 WHERE id = ?', now, g.id);
      break;
    case 'next-period': {
      const p = Math.min(12, (g.period || 0) + 1);
      run('UPDATE games SET period = ?, intermission = 0, clock_remaining = ?, clock_running = 0, clock_set_at = ? WHERE id = ?',
        p, periodLengthSec(p, g.game_type, s), now, g.id);
      break;
    }
    case 'prev-period': {
      const p = Math.max(1, (g.period || 1) - 1);
      run('UPDATE games SET period = ?, intermission = 0, clock_remaining = ?, clock_running = 0, clock_set_at = ? WHERE id = ?',
        p, periodLengthSec(p, g.game_type, s), now, g.id);
      break;
    }
    default:
      throw badReq('Unknown clock action');
  }
  touch(g.id);
  live.publish(g.id);
}

function finalize(gameId, finalType, soWinnerTeamId) {
  const g = getGame(gameId);
  finalType = ['REG', 'OT', 'SO'].includes(finalType) ? finalType : 'REG';
  let so = null;
  if (finalType === 'SO') {
    so = Number(soWinnerTeamId);
    if (so !== g.home_team_id && so !== g.away_team_id) throw badReq('Choose the shootout winner');
  }
  tx(() => {
    run(`UPDATE games SET status = 'final', final_type = ?, so_winner_team_id = ?, clock_running = 0, intermission = 0 WHERE id = ?`, finalType, so, g.id);
    const hasEvents = get("SELECT COUNT(*) AS n FROM game_events WHERE game_id = ? AND type = 'goal'", g.id).n;
    if (hasEvents || finalType === 'SO') recomputeScore(g.id);
    ensureLineups(g.id);
    touch(g.id);
  });
  live.publish(g.id, { kind: 'final' });
}

// Detect a sensible final type from the current period (used by the console's "End game").
function suggestFinalType(g) {
  if (g.period >= 4) return g.home_score === g.away_score ? 'SO' : 'OT';
  return 'REG';
}

function reopen(gameId) {
  const g = getGame(gameId);
  run(`UPDATE games SET status = 'live', so_winner_team_id = NULL, final_type = NULL, clock_running = 0 WHERE id = ?`, g.id);
  recomputeScore(g.id);
  touch(g.id);
  live.publish(g.id);
}

function setStatus(gameId, status) {
  const g = getGame(gameId);
  if (!['scheduled', 'postponed', 'cancelled'].includes(status)) throw badReq('Bad status');
  run('UPDATE games SET status = ?, clock_running = 0 WHERE id = ?', status, g.id);
  touch(g.id);
  live.publish(g.id);
}

// Quick result entry (final score only, no play-by-play)
function quickResult(gameId, { home_score, away_score, final_type }) {
  const g = getGame(gameId);
  const ft = ['REG', 'OT', 'SO'].includes(final_type) ? final_type : 'REG';
  const hs = Math.max(0, Number(home_score) || 0), as = Math.max(0, Number(away_score) || 0);
  run(`UPDATE games SET status = 'final', home_score = ?, away_score = ?, final_type = ?, so_winner_team_id = ?, clock_running = 0 WHERE id = ?`,
    hs, as, ft, ft === 'SO' ? (hs > as ? g.home_team_id : g.away_team_id) : null, g.id);
  touch(g.id);
  live.publish(g.id, { kind: 'final' });
}

function setMeta(gameId, d) {
  const g = getGame(gameId);
  const fields = {};
  for (const k of ['star1_id', 'star2_id', 'star3_id', 'attendance']) if (k in d) fields[k] = intOrNull(d[k]);
  for (const k of ['officials', 'notes']) if (k in d) fields[k] = clean(d[k]);
  update('games', g.id, fields);
  touch(g.id);
  live.publish(g.id);
}

module.exports = {
  getGame, recomputeScore, addEvent, updateEvent, deleteEvent, setShots, adjustShots, ensureLineups, setLineup,
  setStarter, startGame, clock, finalize, suggestFinalType, reopen, setStatus, quickResult, setMeta, defaultStarter,
  STRENGTHS,
};
