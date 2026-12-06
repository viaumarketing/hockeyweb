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
  require('./playoffs').syncGame(gameId);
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
function intOrNull(v) { v = clean(v); const n = Number(v); return v == null || !Number.isInteger(n) || n < 0 ? null : n; }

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
    ev.penalty_class_id = null;
  } else if (type === 'penalty') {
    Object.assign(ev, require('./penalties').resolve(d));
    ev.assist1_id = null; ev.assist2_id = null; ev.strength = null;
    // a bench penalty or a goalie's penalty is served in the box by a skater
    ev.served_by_id = intOrNull(d.served_by_id);
    if (ev.served_by_id && ev.served_by_id === ev.player_id) ev.served_by_id = null;
    if (ev.served_by_id && !playerOnTeam(g, teamId, ev.served_by_id)) throw badReq('The player serving the penalty is not on that team');
  } else {
    ev.assist1_id = null; ev.assist2_id = null; ev.strength = null; ev.pim = null; ev.infraction = null; ev.penalty_class_id = null;
  }
  if (type !== 'penalty') ev.served_by_id = null;
  // everyone named plays for that team in this game
  for (const pid of [ev.player_id, ev.assist1_id, ev.assist2_id]) {
    if (pid && !playerOnTeam(g, teamId, pid)) throw badReq(type === 'goalie' ? 'That goalie is not on that team' : 'A player in this ' + type + ' is not on that team');
  }
  return ev;
}

function badReq(msg) { const e = new Error(msg); e.status = 400; return e; }

// Is this player dressed for / rostered with this team in this game's season?
function playerOnTeam(g, teamId, pid) {
  return !!(get('SELECT 1 FROM game_lineups WHERE game_id = ? AND team_id = ? AND player_id = ?', g.id, teamId, pid)
    || get('SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', g.season_id, teamId, pid));
}

function idList(v) {
  if (v == null || v === '') return [];
  return [...new Set((Array.isArray(v) ? v : String(v).split(',')).map(Number).filter(n => Number.isInteger(n) && n > 0))];
}

// Skaters on the ice for a goal: on_ice_for (scoring team) and on_ice_against (other team), up to 6 each.
function saveOnIce(g, eventId, ev, d) {
  if (!('on_ice_for' in d) && !('on_ice_against' in d)) return;
  const opp = ev.team_id === g.home_team_id ? g.away_team_id : g.home_team_id;
  const forIds = idList(d.on_ice_for);
  const againstIds = idList(d.on_ice_against);
  if (forIds.length) for (const pid of [ev.player_id, ev.assist1_id, ev.assist2_id]) if (pid && !forIds.includes(pid)) forIds.push(pid);
  if (forIds.length > 6 || againstIds.length > 6) throw badReq('At most 6 players can be on the ice for a team');
  for (const pid of forIds) if (!playerOnTeam(g, ev.team_id, pid)) throw badReq('An on-ice player is not on the scoring team');
  for (const pid of againstIds) if (!playerOnTeam(g, opp, pid)) throw badReq('An on-ice player is not on the other team');
  run('DELETE FROM goal_onice WHERE event_id = ?', eventId);
  for (const pid of forIds) run('INSERT OR IGNORE INTO goal_onice (event_id, team_id, player_id) VALUES (?, ?, ?)', eventId, ev.team_id, pid);
  for (const pid of againstIds) run('INSERT OR IGNORE INTO goal_onice (event_id, team_id, player_id) VALUES (?, ?, ?)', eventId, opp, pid);
}

function addEvent(gameId, d) {
  const g = getGame(gameId);
  const ev = validateEvent(g, d);
  const id = tx(() => {
    const newId = insert('game_events', { game_id: g.id, ...ev });
    if (ev.type === 'goal') {
      saveOnIce(g, newId, ev, d);
      if (d.add_shot === true || d.add_shot === 1 || d.add_shot === '1') {
        bumpShots(g, ev.team_id, ev.period, 1);
        if (ev.player_id) bumpPlayerShots(g, ev.team_id, ev.player_id, 1);
      }
      recomputeScore(g.id);
    }
    touch(g.id);
    return newId;
  });
  live.publish(g.id, ev.type === 'goal' ? { kind: 'goal', team_id: ev.team_id, event_id: id } : { kind: ev.type, event_id: id });
  return id;
}

function updateEvent(gameId, eventId, d) {
  const g = getGame(gameId);
  const existing = get('SELECT * FROM game_events WHERE id = ? AND game_id = ?', Number(eventId), g.id);
  if (!existing) throw badReq('Event not found');
  const merged = { ...existing, ...d, type: existing.type };
  if ('pim' in d && !('penalty_class_id' in d)) merged.penalty_class_id = null;   // new minutes without a length: match on minutes
  const ev = validateEvent(g, merged);
  tx(() => {
    update('game_events', existing.id, ev);
    if (ev.type === 'goal') saveOnIce(g, existing.id, ev, d);
    recomputeScore(g.id);
    touch(g.id);
  });
  live.publish(g.id, { kind: 'edit', event_id: existing.id });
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

function bumpShots(g, teamId, period, delta) {
  const row = get('SELECT shots FROM game_shots WHERE game_id = ? AND team_id = ? AND period = ?', g.id, teamId, period);
  run(`INSERT INTO game_shots (game_id, team_id, period, shots) VALUES (?, ?, ?, ?)
    ON CONFLICT(game_id, team_id, period) DO UPDATE SET shots = excluded.shots`, g.id, teamId, period, Math.max(0, (row ? row.shots : 0) + delta));
}

function bumpPlayerShots(g, teamId, playerId, delta) {
  const row = get('SELECT shots FROM game_player_stats WHERE game_id = ? AND player_id = ?', g.id, playerId);
  const v = Math.max(0, ((row && row.shots) || 0) + delta);
  run(`INSERT INTO game_player_stats (game_id, player_id, team_id, shots) VALUES (?, ?, ?, ?)
    ON CONFLICT(game_id, player_id) DO UPDATE SET shots = excluded.shots, team_id = excluded.team_id`, g.id, playerId, teamId, v);
}

// +/- a team shot; optionally credit (or remove) it from a shooter
function adjustShots(gameId, teamId, period, delta, playerId) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  period = Math.max(1, Math.min(12, Number(period) || 1));
  delta = Math.sign(Number(delta) || 0) * Math.min(5, Math.abs(Number(delta) || 0));
  const pid = Number(playerId) || null;
  if (pid && !playerOnTeam(g, teamId, pid)) throw badReq('That player is not on this team');
  tx(() => {
    bumpShots(g, teamId, period, delta);
    if (pid) bumpPlayerShots(g, teamId, pid, delta);
    touch(g.id);
  });
  live.publish(g.id);
}

// Individual line for one player in one game: shots on goal and/or time on ice (seconds)
function setPlayerStats(gameId, playerId, d) {
  const g = getGame(gameId);
  const pid = Number(playerId);
  const teamId = (get('SELECT team_id FROM game_lineups WHERE game_id = ? AND player_id = ?', g.id, pid) || {}).team_id
    || (get('SELECT team_id FROM roster WHERE season_id = ? AND player_id = ? AND team_id IN (?, ?)', g.season_id, pid, g.home_team_id, g.away_team_id) || {}).team_id;
  if (!teamId) throw badReq('That player is not in this game');
  const cur = get('SELECT * FROM game_player_stats WHERE game_id = ? AND player_id = ?', g.id, pid) || {};
  const num = (v, max) => (v === '' || v == null ? null : Math.max(0, Math.min(max, Math.round(Number(v) || 0))));
  const shots = 'shots' in d ? num(d.shots, 60) : (cur.shots ?? null);
  const toi = 'toi' in d ? num(d.toi, 4 * 3600) : (cur.toi ?? null);
  if (shots == null && toi == null) run('DELETE FROM game_player_stats WHERE game_id = ? AND player_id = ?', g.id, pid);
  else {
    run(`INSERT INTO game_player_stats (game_id, player_id, team_id, shots, toi) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(game_id, player_id) DO UPDATE SET shots = excluded.shots, toi = excluded.toi, team_id = excluded.team_id`, g.id, pid, teamId, shots, toi);
  }
  touch(g.id);
  live.publish(g.id);
}

// Default lineups: each team's active roster, leaving out anyone serving a suspension in this game
function ensureLineups(gameId) {
  const g = getGame(gameId);
  const suspended = require('./suspensions').suspendedPlayerIds(g.id);
  for (const tid of [g.home_team_id, g.away_team_id]) {
    const has = get('SELECT COUNT(*) AS n FROM game_lineups WHERE game_id = ? AND team_id = ?', g.id, tid).n;
    if (has) continue;
    const players = all("SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active'", g.season_id, tid);
    for (const p of players) {
      if (suspended.has(p.player_id)) continue;
      run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, tid, p.player_id);
    }
  }
}

// Dress one more player (picked in the console but missing from the lineup)
function addToLineup(gameId, teamId, playerId) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  const pid = Number(playerId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  if (!get('SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', g.season_id, teamId, pid)) throw badReq('That player is not on the roster');
  ensureLineups(g.id);   // a team with no lineup yet gets its usual one first, not just this player
  run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, teamId, pid);
  touch(g.id);
  live.publish(g.id);
}

// added: players new to the system that the console added before saving the lineup, when it
// didn't know their ids yet: the id of each request that added one. The console sends its changes
// in order, so that request was saved first, with the new player's id (console_requests).
function setLineup(gameId, teamId, playerIds, added = []) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  const ids = [...new Set(playerIds.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  for (const ref of (Array.isArray(added) ? added : []).slice(0, 40)) {
    const r = get('SELECT event_id FROM console_requests WHERE game_id = ? AND request_id = ?', g.id, String(ref).slice(0, 64));
    if (r && r.event_id && !ids.includes(r.event_id)) ids.push(r.event_id);
  }
  for (const pid of ids) if (!playerOnTeam(g, teamId, pid)) throw badReq('A player in the lineup is not on that team');
  // only who was taken out or added changes, so the change history shows just that
  tx(() => {
    const keep = new Set(ids);
    for (const r of all('SELECT player_id FROM game_lineups WHERE game_id = ? AND team_id = ?', g.id, teamId)) {
      if (!keep.has(r.player_id)) run('DELETE FROM game_lineups WHERE game_id = ? AND team_id = ? AND player_id = ?', g.id, teamId, r.player_id);
    }
    for (const pid of ids) {
      run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, teamId, pid);
    }
    touch(g.id);
  });
  live.publish(g.id);
}

// ---------------------------------------------------------------------------
// Players added and jersey numbers changed on the scoresheet. Both are the team's roster for the
// season (the number is the one on the roster), so the rosters, stats and game pages all show them.
// Who may do it is the route's to say (auth.mayEditGameRoster).
// ---------------------------------------------------------------------------
const POSITIONS = ['C', 'LW', 'RW', 'F', 'D', 'G'];
const OFF_TEAM = ['released', 'traded'];   // roster statuses that mean "not on the team"

// A jersey number as typed: "#9" and " 9 " are 9; up to three digits ("00" is a number); empty: none
function cleanNumber(v) {
  const s = String(v == null ? '' : v).trim().replace(/^#\s*/, '');
  if (!s) return null;
  if (!/^\d{1,3}$/.test(s)) throw badReq('A jersey number is one to three digits');
  return s;
}
const cleanName = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 60);

// Add a player to a team for this game: someone already in the system (d.player_id) or someone new
// (d.first_name, d.last_name, d.position). They go on the team's roster for the season, as an
// active player or an affiliate player called up (AP, d.status), and are dressed for the game.
// A player on another team's roster this season is the league office's to add (o.office): it's
// a move between teams. A new player named like someone already in the system is added only when
// d.new_person says it's someone else, so nobody gets a second profile by mistake.
// Returns the player's id.
function addPlayer(gameId, teamId, d, o = {}) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  const status = d.status === 'AP' ? 'AP' : 'active';
  const number = cleanNumber(d.number);
  const moves = require('./moves');
  const pid = tx(() => {
    let id = Number(d.player_id) || 0;
    if (id) {
      const p = get('SELECT first_name, last_name FROM players WHERE id = ?', id);
      if (!p) throw badReq('That player was not found');
      // not even the league office puts a player in both teams' lineups for one game
      const opp = teamId === g.home_team_id ? g.away_team_id : g.home_team_id;
      if (get("SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ? AND status NOT IN ('released', 'traded')", g.season_id, opp, id)
        || get('SELECT 1 FROM game_lineups WHERE game_id = ? AND team_id = ? AND player_id = ?', g.id, opp, id)) {
        throw badReq(`${p.first_name} ${p.last_name} plays for the other team in this game`);
      }
      const elsewhere = get(`SELECT t.city, t.name FROM roster r JOIN teams t ON t.id = r.team_id
        WHERE r.season_id = ? AND r.player_id = ? AND r.team_id != ? AND r.status NOT IN ('released', 'traded')`, g.season_id, id, teamId);
      if (elsewhere && !o.office) throw badReq(`${p.first_name} ${p.last_name} is on the ${elsewhere.city} ${elsewhere.name} roster this season. Ask the league office to add them.`);
    } else {
      const first = cleanName(d.first_name), last = cleanName(d.last_name);
      if (!first || !last) throw badReq('A new player needs a first and a last name');
      const same = all(`SELECT p.birthdate, (SELECT t.abbr FROM roster r JOIN teams t ON t.id = r.team_id WHERE r.player_id = p.id ORDER BY r.season_id DESC, r.id DESC LIMIT 1) AS team
        FROM players p WHERE fold(trim(p.first_name)) = fold(?) AND fold(trim(p.last_name)) = fold(?)`, first, last);
      if (same.length && !d.new_person) {
        const desc = same.map(p => [p.birthdate ? 'born ' + p.birthdate.slice(0, 4) : null, p.team ? 'last with ' + p.team : null].filter(Boolean).join(', ') || 'no details').join('; ');
        throw badReq(`${first} ${last} is already in the system (${desc}). Find them by name to add them, or add a new player only if this is someone else.`);
      }
      id = insert('players', { first_name: first, last_name: last, position: POSITIONS.includes(d.position) ? d.position : 'F' });
    }
    const was = get('SELECT * FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', g.season_id, teamId, id);
    if (!was) {
      insert('roster', { season_id: g.season_id, team_id: teamId, player_id: id, number, status });
      moves.joined({ seasonId: g.season_id, teamId, playerId: id, status, userId: o.userId || null });
    } else if (OFF_TEAM.includes(was.status)) {
      // back on the team: released earlier, or traded away and back
      update('roster', was.id, { status, number: number ?? was.number });
      moves.joined({ seasonId: g.season_id, teamId, playerId: id, status, userId: o.userId || null });
    } else if (number != null && number !== was.number) {
      update('roster', was.id, { number });   // already on the team: dressed, with the number given
    }
    ensureLineups(g.id);   // a team with no lineup yet gets its usual one first, not just this player
    run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, teamId, id);
    touch(g.id);
    return id;
  });
  live.publish(g.id);
  return pid;
}

// Jersey numbers changed on the scoresheet ({ player id: number }): the team's roster numbers
function setNumbers(gameId, teamId, numbers) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  const list = numbers && typeof numbers === 'object' && !Array.isArray(numbers) ? Object.entries(numbers) : [];
  if (list.length > 100) throw badReq('Too many numbers at once');
  let changed = 0;
  tx(() => {
    for (const [k, v] of list) {
      const pid = Number(k);
      const r = Number.isInteger(pid) && pid > 0 ? get('SELECT id, number FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', g.season_id, teamId, pid) : null;
      if (!r) throw badReq("A player whose number changed is not on that team's roster");
      const n = cleanNumber(v);
      if (n !== r.number) { update('roster', r.id, { number: n }); changed++; }
    }
    if (changed) touch(g.id);
  });
  if (changed) live.publish(g.id);
}

function defaultStarter(g, teamId) {
  // the goalie with the most starts this season, otherwise the first roster goalie (never a suspended one)
  const suspended = require('./suspensions').suspendedPlayerIds(g.id);
  const r = all(`SELECT r.player_id FROM roster r JOIN players p ON p.id = r.player_id
    LEFT JOIN (SELECT e.player_id, COUNT(*) AS n FROM game_events e JOIN games gg ON gg.id = e.game_id
               WHERE e.type = 'goalie' AND gg.season_id = ? AND e.team_id = ? GROUP BY e.player_id) st ON st.player_id = r.player_id
    WHERE r.season_id = ? AND r.team_id = ? AND p.position = 'G' AND r.status = 'active'
    ORDER BY COALESCE(st.n, 0) DESC, CAST(r.number AS INTEGER)`, g.season_id, teamId, g.season_id, teamId)
    .find(x => !suspended.has(x.player_id));
  return r ? r.player_id : null;
}

function setStarter(gameId, teamId, playerId) {
  const g = getGame(gameId);
  teamId = Number(teamId);
  if (teamId !== g.home_team_id && teamId !== g.away_team_id) throw badReq('Team is not in this game');
  const pid = intOrNull(playerId);
  if (pid && !playerOnTeam(g, teamId, pid)) throw badReq('That goalie is not on that team');
  const first = get("SELECT * FROM game_events WHERE game_id = ? AND team_id = ? AND type = 'goalie' ORDER BY period, elapsed, id LIMIT 1", g.id, teamId);
  if (first && first.period === 1 && first.elapsed === 0) {
    run('UPDATE game_events SET player_id = ? WHERE id = ?', pid, first.id);
  } else {
    insert('game_events', { game_id: g.id, type: 'goalie', team_id: teamId, period: 1, elapsed: 0, player_id: pid });
  }
  touch(g.id);
  live.publish(g.id);
}

const CLOCK_MODES = ['run', 'arena'];

function startGame(gameId, opts = {}) {
  const g = getGame(gameId);
  const s = getSettings();
  const mode = CLOCK_MODES.includes(opts.clock_mode) ? opts.clock_mode : (g.clock_mode || 'run');
  tx(() => {
    run(`UPDATE games SET status = 'live', period = 1, intermission = 0, clock_remaining = ?, clock_running = 0, clock_set_at = ?,
      final_type = NULL, so_winner_team_id = NULL, clock_mode = ? WHERE id = ?`, periodLengthSec(1, g.game_type, s), Date.now(), mode, g.id);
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
  const rem = clockRemaining(g, now, true);   // the stored clock, even while the arena clock is used
  const len = periodLengthSec(g.period || 1, g.game_type, s);
  const given = value == null || value === '' || !Number.isFinite(Number(value)) ? null : Math.max(0, Math.min(len, Math.round(Number(value))));
  switch (action) {
    // start and stop can carry the time the scorekeeper saw, so a request that waited in an
    // offline queue still starts or stops the clock at the right time
    case 'start':
      if (g.status !== 'live') throw badReq('Start the game first');
      if (g.clock_mode === 'arena') throw badReq('This game is timed on the arena clock. Switch to "Run the clock here" first.');
      run('UPDATE games SET clock_remaining = ?, clock_running = 1, clock_set_at = ?, intermission = 0 WHERE id = ?', given ?? (rem == null ? len : rem), now, g.id);
      break;
    case 'stop':
      run('UPDATE games SET clock_remaining = ?, clock_running = 0, clock_set_at = ? WHERE id = ?', given ?? (rem == null ? len : rem), now, g.id);
      break;
    case 'set':
      run('UPDATE games SET clock_remaining = ?, clock_set_at = ? WHERE id = ?', given ?? 0, now, g.id);
      break;
    // back into a period that was ended by mistake, with the clock stopped at the given time
    case 'resume':
      if (g.status !== 'live') throw badReq('Start the game first');
      run('UPDATE games SET intermission = 0, clock_remaining = ?, clock_running = 0, clock_set_at = ? WHERE id = ?', given ?? 0, now, g.id);
      break;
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

// The signatures on the game sheet were for a result that no longer stands (officials.js)
function unsign(gameId) {
  run('DELETE FROM game_signoffs WHERE game_id = ?', gameId);
  run('UPDATE games SET official_at = NULL, official_by = NULL WHERE id = ? AND official_at IS NOT NULL', gameId);
}

function reopen(gameId) {
  const g = getGame(gameId);
  tx(() => {
    run(`UPDATE games SET status = 'live', so_winner_team_id = NULL, final_type = NULL, clock_running = 0 WHERE id = ?`, g.id);
    unsign(g.id);
    recomputeScore(g.id);
    touch(g.id);
  });
  live.publish(g.id);
}

function setStatus(gameId, status) {
  const g = getGame(gameId);
  if (!['scheduled', 'postponed', 'cancelled'].includes(status)) throw badReq('Bad status');
  // back to unplayed: a scoresheet has to be cleared first; a score typed in by hand goes
  if (status !== 'cancelled' && get('SELECT 1 FROM game_events WHERE game_id = ? LIMIT 1', g.id)) {
    throw badReq(`This game has a scoresheet. Delete its goals and penalties in the scoresheet before marking it ${status}.`);
  }
  tx(() => {
    if (status === 'cancelled') run('UPDATE games SET status = ?, clock_running = 0 WHERE id = ?', status, g.id);
    else {
      run(`UPDATE games SET status = ?, home_score = 0, away_score = 0, final_type = NULL, so_winner_team_id = NULL,
        period = 0, intermission = 0, clock_running = 0, clock_remaining = NULL, clock_set_at = NULL WHERE id = ?`, status, g.id);
    }
    unsign(g.id);
    touch(g.id);
  });
  live.publish(g.id, { kind: 'status', status });
}

// Quick result entry (final score only, no play-by-play)
function quickResult(gameId, { home_score, away_score, final_type }) {
  const g = getGame(gameId);
  const ft = ['REG', 'OT', 'SO'].includes(final_type) ? final_type : 'REG';
  const hs = Math.max(0, Math.floor(Number(home_score)) || 0), as = Math.max(0, Math.floor(Number(away_score)) || 0);
  if (get("SELECT 1 FROM game_events WHERE game_id = ? AND type = 'goal' LIMIT 1", g.id)) {
    throw badReq('This game has a scoresheet: the score comes from its goals. Open the scoresheet to change them.');
  }
  if (ft !== 'REG' && Math.abs(hs - as) !== 1) throw badReq(`A game decided in ${ft === 'OT' ? 'overtime' : 'a shootout'} is won by one goal`);
  if (hs === as && g.game_type === 'playoff') throw badReq('A playoff game needs a winner');
  run(`UPDATE games SET status = 'final', home_score = ?, away_score = ?, final_type = ?, so_winner_team_id = ?, clock_running = 0 WHERE id = ?`,
    hs, as, ft, ft === 'SO' ? (hs > as ? g.home_team_id : g.away_team_id) : null, g.id);
  touch(g.id);
  live.publish(g.id, { kind: 'final' });
}

function setMeta(gameId, d) {
  const g = getGame(gameId);
  const fields = {};
  for (const k of ['star1_id', 'star2_id', 'star3_id', 'attendance']) if (k in d) fields[k] = intOrNull(d[k]);
  for (const k of ['star1_id', 'star2_id', 'star3_id']) {
    if (fields[k] && !playerOnTeam(g, g.home_team_id, fields[k]) && !playerOnTeam(g, g.away_team_id, fields[k])) throw badReq('A star is not on either team');
  }
  for (const k of ['officials', 'notes']) if (k in d) fields[k] = clean(d[k]) == null ? null : String(d[k]).slice(0, k === 'officials' ? 300 : 5000) || null;
  if ('clock_mode' in d) {
    if (!CLOCK_MODES.includes(d.clock_mode)) throw badReq('Unknown clock mode');
    fields.clock_mode = d.clock_mode;
    // stop a running clock where it is when switching to the arena clock
    if (d.clock_mode === 'arena' && g.clock_running) Object.assign(fields, { clock_remaining: clockRemaining(g), clock_running: 0, clock_set_at: Date.now() });
  }
  if (!Object.keys(fields).length) return;
  update('games', g.id, fields);
  touch(g.id);
  live.publish(g.id);
}

module.exports = {
  getGame, recomputeScore, addEvent, updateEvent, deleteEvent, setShots, adjustShots, setPlayerStats, ensureLineups, setLineup, addToLineup,
  addPlayer, setNumbers, cleanNumber, setStarter, startGame, clock, finalize, suggestFinalType, reopen, setStatus, quickResult, setMeta, defaultStarter,
  STRENGTHS, CLOCK_MODES,
};
