'use strict';
// Suspensions for players and team staff (coaches, trainers, managers).
//
// A suspension is served one of three ways:
//   games       the team's next N league games after the incident (the incident game itself never counts)
//   date        every game from the start date through the end date
//   indefinite  every game until the league lifts it
// Games served are worked out from the schedule (final games count, postponed/cancelled/exhibition games don't),
// so nobody has to tick them off. If a suspended player is traded, the rest of the suspension is served with the
// new team. The player profile, rosters, game sheets and the scorekeeper console all read from here.

const { all, get, run, tx, insert, update } = require('../db');
const { getSettings, currentSeason } = require('./settings');
const fmt = require('./format');
const st = require('./stats');

const KINDS = { games: 'Number of games', date: 'Until a date', indefinite: 'Indefinite' };
const STATE = { upcoming: 'Upcoming', active: 'Serving', served: 'Served', lifted: 'Lifted', rescinded: 'Rescinded' };
const REASONS = ['Match penalty', 'Game misconduct', 'Gross misconduct', 'Checking to the head', 'Abuse of officials', 'Fighting',
  'Instigator in the final five minutes', 'Leaving the bench', 'Spearing', 'Butt-ending', 'Kneeing', 'Boarding', 'Checking from behind',
  'Accumulated game misconducts', 'Conduct detrimental to the league', 'Under league review'];

function err(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = v => (v == null ? '' : String(v).trim());

function today() { return fmt.todayISO(getSettings().timezone); }

// ---------------------------------------------------------------------------
// Working out which games a suspension covers
// ---------------------------------------------------------------------------
function startEpoch(g, tz) { return fmt.zonedEpoch(g.date, g.time, tz); }

function compute(s, ctx) {
  const { gamesByTeam, moves, now, tz, teams } = ctx;
  const segs = [{ team_id: s.team_id, from: s.start_date }, ...(moves.get(s.id) || []).map(m => ({ team_id: m.team_id, from: m.from_date }))]
    .sort((a, b) => a.from.localeCompare(b.from)); // stable: a move on the start date replaces the first team
  segs.forEach((x, i) => { x.to = segs[i + 1] ? segs[i + 1].from : null; });
  const seen = new Set();
  let pool = [];
  for (const sg of segs) {
    for (const g of gamesByTeam.get(sg.team_id) || []) {
      if (g.date < sg.from || (sg.to && g.date >= sg.to) || g.id === s.game_id || seen.has(g.id)) continue;
      seen.add(g.id);
      pool.push({ ...g, team_id: sg.team_id });
    }
  }
  pool.sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')) || a.id - b.id);

  const adjust = s.kind === 'games' ? Math.max(0, s.served_adjust || 0) : 0;
  let covered;
  if (s.status === 'rescinded') covered = [];
  else if (s.kind === 'games') covered = pool.slice(0, Math.max(0, (s.games || 0) - adjust));
  else if (s.kind === 'date') covered = pool.filter(g => !s.end_date || g.date <= s.end_date);
  else covered = pool;
  // lifted early: only games that started before the league lifted it
  if (s.status === 'lifted' && s.ended_at) covered = covered.filter(g => startEpoch(g, tz) < s.ended_at);
  covered = covered.map((g, i) => ({ ...g, nth: i + 1 + adjust }));

  const servedGames = covered.filter(g => g.status === 'final');
  const served = servedGames.length + adjust;
  const nowDate = now.date;
  let state;
  if (s.status === 'rescinded') state = 'rescinded';
  else if (s.status === 'lifted') state = 'lifted';
  else if (s.kind === 'games') state = served >= (s.games || 0) ? 'served' : s.start_date > nowDate ? 'upcoming' : 'active';
  else if (s.kind === 'date') state = s.end_date && s.end_date < nowDate ? 'served' : s.start_date > nowDate ? 'upcoming' : 'active';
  else state = s.start_date > nowDate ? 'upcoming' : 'active';

  const remaining = s.kind === 'games' ? Math.max(0, (s.games || 0) - served) : null;
  const upcomingGames = covered.filter(g => g.status !== 'final');
  const lengthText = s.kind === 'games' ? `${s.games} game${s.games === 1 ? '' : 's'}`
    : s.kind === 'date' ? `Through ${fmt.fmtDate(s.end_date, 'medium').replace(/^\w+, /, '')}` : 'Indefinite';
  let progressText;
  if (state === 'rescinded') progressText = 'Rescinded';
  else if (state === 'lifted') progressText = `Lifted${s.kind === 'games' ? ` after ${served} of ${s.games} games` : ''}`;
  else if (s.kind === 'games') progressText = state === 'served' ? `Served (${s.games} of ${s.games})` : `${served} of ${s.games} served · ${remaining} to go`;
  else if (s.kind === 'date') progressText = state === 'served' ? 'Served' : `${servedGames.length} game${servedGames.length === 1 ? '' : 's'} missed so far`;
  else progressText = `${servedGames.length} game${servedGames.length === 1 ? '' : 's'} missed so far · until reinstated`;
  // remaining games beyond the current schedule carry over (playoffs, next season)
  const carriesOver = s.kind === 'games' && ['active', 'upcoming'].includes(state) && upcomingGames.length < remaining;

  const team = teams.get(s.team_id) || null;
  const lastSeg = segs[segs.length - 1];
  const currentTeam = teams.get(lastSeg.team_id) || team;
  return {
    ...s, state, stateLabel: STATE[state], current: state === 'active' || state === 'upcoming',
    covered, servedGames, upcomingGames, served, remaining, lengthText, progressText, carriesOver,
    team, currentTeam, isStaff: s.person_type === 'staff',
    moves: segs.slice(1).map(x => ({ team: teams.get(x.team_id) || null, from: x.from })),
    who: s.person_type === 'staff' ? `${s.person_name}${s.person_role ? ` (${s.person_role})` : ''}` : s.person_name,
  };
}

function everything() {
  const now = { date: today() };
  return st.memo(`suspensions:${now.date}`, () => {
    const rows = all('SELECT * FROM suspensions ORDER BY start_date DESC, id DESC');
    const out = { list: [], byId: new Map(), byGame: new Map() };
    if (!rows.length) return out;
    const tz = getSettings().timezone;
    const minDate = rows.reduce((m, r) => (r.start_date < m ? r.start_date : m), rows[0].start_date);
    const gamesByTeam = new Map();
    for (const g of all(`SELECT id, date, time, status, game_type, season_id, home_team_id, away_team_id FROM games
      WHERE date >= ? AND status NOT IN ('postponed', 'cancelled') AND game_type != 'exhibition' ORDER BY date, time, id`, minDate)) {
      for (const t of [g.home_team_id, g.away_team_id]) {
        if (!gamesByTeam.has(t)) gamesByTeam.set(t, []);
        gamesByTeam.get(t).push(g);
      }
    }
    const moves = new Map();
    for (const m of all('SELECT * FROM suspension_moves ORDER BY from_date')) {
      if (!moves.has(m.suspension_id)) moves.set(m.suspension_id, []);
      moves.get(m.suspension_id).push(m);
    }
    const ctx = { gamesByTeam, moves, now: { ...now, ms: Date.now() }, tz, teams: st.teamsMap().map };
    for (const r of rows) {
      const s = compute(r, ctx);
      out.list.push(s);
      out.byId.set(s.id, s);
      for (const g of s.covered) {
        if (!out.byGame.has(g.id)) out.byGame.set(g.id, []);
        out.byGame.get(g.id).push({ s, nth: g.nth, team_id: g.team_id, served: g.status === 'final' });
      }
    }
    return out;
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
const visible = (s, publicOnly) => !publicOnly || (s.public && s.state !== 'rescinded');

function getSuspension(id) {
  const s = everything().byId.get(Number(id));
  if (!s) throw err('Suspension not found', 404);
  return s;
}

// filters: teamId (started with or now serving with), playerId, states [], publicOnly, seasonId
function list({ teamId, playerId, states, publicOnly, seasonId } = {}) {
  return everything().list.filter(s => visible(s, publicOnly)
    && (!teamId || s.team_id === teamId || (s.currentTeam && s.currentTeam.id === teamId))
    && (!playerId || s.player_id === playerId)
    && (!states || states.includes(s.state))
    && (!seasonId || s.season_id === seasonId || s.current));
}

// Everyone serving a suspension in this game: [{ s, nth, team_id, served }]
function forGame(gameId, { publicOnly } = {}) {
  return (everything().byGame.get(Number(gameId)) || []).filter(x => visible(x.s, publicOnly));
}

// Player ids who are not eligible for a game (all suspensions, public or not)
function suspendedPlayerIds(gameId) {
  return new Set(forGame(gameId).filter(x => x.s.player_id).map(x => x.s.player_id));
}

function currentByPlayer({ publicOnly } = {}) {
  const m = new Map();
  for (const s of everything().list) if (s.current && s.player_id && visible(s, publicOnly) && !m.has(s.player_id)) m.set(s.player_id, s);
  return m;
}
function currentByStaff({ publicOnly } = {}) {
  const m = new Map();
  for (const s of everything().list) if (s.current && s.staff_id && visible(s, publicOnly) && !m.has(s.staff_id)) m.set(s.staff_id, s);
  return m;
}
function forPlayer(playerId, { publicOnly } = {}) {
  return everything().list.filter(s => s.player_id === Number(playerId) && visible(s, publicOnly));
}

// Adds .susp (the current suspension, if any) to roster rows ({ id | player_id }) and staff rows ({ id })
function decorateRoster(rows, opts) {
  const m = currentByPlayer(opts);
  for (const r of rows) r.susp = m.get(r.player_id || r.id) || null;
  return rows;
}
function decorateStaff(rows, opts) {
  const m = currentByStaff(opts);
  for (const r of rows) r.susp = m.get(r.id) || null;
  return rows;
}

// One line for a game sheet: "Game 2 of 3", "Through Jan 4", "Indefinite"
function gameNote(x) {
  if (x.s.kind === 'games') return `Game ${x.nth} of ${x.s.games}`;
  if (x.s.kind === 'date') return x.s.lengthText;
  return 'Indefinite';
}

// ---------------------------------------------------------------------------
// Changes (league only; routes check permissions)
// ---------------------------------------------------------------------------
function parse(d, existing) {
  const teamId = Number(d.team_id || (existing && existing.team_id));
  const team = st.teamsMap().map.get(teamId);
  if (!team) throw err('Choose a team');
  const out = { team_id: teamId };

  // who: "player:ID", "staff:ID" or "other" (+ person_name / person_role)
  const who = str(d.person || (existing ? (existing.player_id ? `player:${existing.player_id}` : existing.staff_id ? `staff:${existing.staff_id}` : 'other') : ''));
  const [type, idStr] = who.split(':');
  if (type === 'player') {
    const p = get('SELECT * FROM players WHERE id = ?', Number(idStr));
    if (!p) throw err('Choose the player');
    Object.assign(out, { person_type: 'player', player_id: p.id, staff_id: null, person_name: `${p.first_name} ${p.last_name}`, person_role: null });
  } else if (type === 'staff') {
    const m = get('SELECT * FROM staff WHERE id = ?', Number(idStr));
    if (!m || m.team_id !== teamId) throw err('That staff member is not with this team');
    Object.assign(out, { person_type: 'staff', player_id: null, staff_id: m.id, person_name: m.name, person_role: m.role });
  } else if (type === 'other') {
    const name = str(d.person_name || (existing && existing.person_name)).slice(0, 80);
    if (!name) throw err('Enter the name of the person being suspended');
    Object.assign(out, { person_type: 'staff', player_id: null, staff_id: null, person_name: name, person_role: str(d.person_role).slice(0, 60) || null });
  } else throw err('Choose who is being suspended');

  const infraction = str(d.infraction).slice(0, 200);
  if (!infraction) throw err('Enter the reason for the suspension');
  out.infraction = infraction;

  out.game_id = null;
  out.event_id = null;
  if (str(d.game_id)) {
    const g = get('SELECT * FROM games WHERE id = ?', Number(d.game_id));
    if (!g) throw err('Incident game not found');
    if (g.home_team_id !== teamId && g.away_team_id !== teamId) throw err('The incident game must involve this team');
    out.game_id = g.id;
    if (str(d.event_id)) {
      const e = get("SELECT * FROM game_events WHERE id = ? AND game_id = ? AND type = 'penalty'", Number(d.event_id), g.id);
      if (e) out.event_id = e.id;
    }
  }
  const incident = out.game_id ? get('SELECT date, season_id FROM games WHERE id = ?', out.game_id) : null;
  out.start_date = str(d.start_date) || (incident ? incident.date : today());
  if (!ISO.test(out.start_date)) throw err('Start date must be a date (YYYY-MM-DD)');
  const season = incident ? { id: incident.season_id } : currentSeason();
  out.season_id = season ? season.id : null;

  const kind = KINDS[d.kind] ? d.kind : 'games';
  out.kind = kind;
  out.games = null; out.end_date = null; out.served_adjust = 0;
  if (kind === 'games') {
    const n = Math.floor(Number(d.games));
    if (!(n >= 1 && n <= 99)) throw err('Number of games must be between 1 and 99');
    out.games = n;
    out.served_adjust = Math.max(0, Math.min(n, Math.floor(Number(d.served_adjust) || 0)));
  } else if (kind === 'date') {
    out.end_date = str(d.end_date);
    if (!ISO.test(out.end_date)) throw err('Enter the last day of the suspension');
    if (out.end_date < out.start_date) throw err('The end date is before the start date');
  }
  // forms send public=0 (hidden) then public=1 (checkbox), so the last value wins
  const pub = Array.isArray(d.public) ? d.public[d.public.length - 1] : d.public;
  out.public = pub === undefined ? (existing ? existing.public : 1) : (pub === '1' || pub === 1 || pub === true ? 1 : 0);
  out.notes = str(d.notes).slice(0, 2000) || null;
  return out;
}

function create(d, user) {
  const data = parse(d, null);
  const id = insert('suspensions', { ...data, status: 'active', created_by: user ? user.id : null });
  require('./notify').suspension(id, user);   // the team's managers are told
  return id;
}

function edit(id, d) {
  const s = getSuspension(id);
  const data = parse(d, s);
  tx(() => {
    update('suspensions', s.id, data);
    // a different starting team makes earlier trade moves meaningless
    if (data.team_id !== s.team_id) run('DELETE FROM suspension_moves WHERE suspension_id = ?', s.id);
  });
}

function lift(id, note) {
  const s = getSuspension(id);
  if (s.status !== 'active') throw err('This suspension is already ' + s.status);
  update('suspensions', s.id, { status: 'lifted', ended_at: Date.now(), end_note: str(note).slice(0, 300) || null });
}
function rescind(id, note) {
  const s = getSuspension(id);
  update('suspensions', s.id, { status: 'rescinded', ended_at: Date.now(), end_note: str(note).slice(0, 300) || null });
}
function reinstate(id) {
  const s = getSuspension(id);
  update('suspensions', s.id, { status: 'active', ended_at: null, end_note: null });
}
function remove(id) {
  const s = getSuspension(id);
  run('DELETE FROM suspensions WHERE id = ?', s.id);
}

// Trade approved: the player's unfinished suspensions are served with the new team from `date`
function followTrade(playerId, toTeamId, date) {
  const d = date || today();
  for (const s of everything().list) {
    if (s.player_id !== Number(playerId) || !s.current) continue;
    if (s.currentTeam && s.currentTeam.id === toTeamId) continue;
    const from = d > s.start_date ? d : s.start_date;
    run('INSERT OR REPLACE INTO suspension_moves (suspension_id, team_id, from_date) VALUES (?, ?, ?)', s.id, toTeamId, from);
  }
}

// ---------------------------------------------------------------------------
// Penalties the league should look at: majors over the review threshold, game misconducts, match penalties
// ---------------------------------------------------------------------------
function flagged(e, minPim) {
  if (e.type !== 'penalty') return false;
  if (require('./penalties').needsReview(e)) return true;   // lengths and infractions the league marked for review
  if (/match|game misconduct|gross misconduct/i.test(e.infraction || '')) return true;
  return minPim > 0 && (e.pim || 0) >= minPim;
}

function reviewQueue({ teamId, days = 60 } = {}) {
  const minPim = getSettings().review_pim;
  const since = fmt.addDays(today(), -days);
  const rows = all(`SELECT e.*, g.date, g.time, g.home_team_id, g.away_team_id, g.game_type, g.status AS game_status FROM game_events e JOIN games g ON g.id = e.game_id
    WHERE e.type = 'penalty' AND g.date >= ? AND g.status IN ('live', 'final')
      AND NOT EXISTS (SELECT 1 FROM penalty_reviews r WHERE r.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM suspensions s WHERE s.event_id = e.id OR (s.game_id = e.game_id AND e.player_id IS NOT NULL AND s.player_id = e.player_id))
    ORDER BY g.date DESC, g.time DESC, e.period DESC, e.elapsed DESC`, since);
  const teams = st.teamsMap().map, players = st.playersMap();
  return rows.filter(e => flagged(e, minPim) && (!teamId || e.team_id === teamId)).map(e => {
    const p = e.player_id ? players.get(e.player_id) : null;
    const opp = teams.get(e.team_id === e.home_team_id ? e.away_team_id : e.home_team_id);
    return { ...e, team: teams.get(e.team_id), opp, player: p, who: p ? `${p.first_name} ${p.last_name}` : 'Bench', periodLabel: fmt.periodLabel(e.period, e.game_type), time: fmt.mmss(e.elapsed) };
  });
}

function dismissReview(eventId, user, note) {
  const e = get("SELECT * FROM game_events WHERE id = ? AND type = 'penalty'", Number(eventId));
  if (!e) throw err('Penalty not found', 404);
  run('INSERT OR REPLACE INTO penalty_reviews (event_id, decided_by, note) VALUES (?, ?, ?)', e.id, user ? user.id : null, str(note).slice(0, 300) || null);
}

// event id -> suspension, for marking penalties on a game sheet
function byEvent(gameId, { publicOnly } = {}) {
  const m = new Map();
  for (const s of everything().list) {
    if (s.game_id !== Number(gameId) || !visible(s, publicOnly)) continue;
    if (s.event_id) m.set(s.event_id, s);
    else if (s.player_id) m.set(`p${s.player_id}`, s);
  }
  return m;
}

module.exports = {
  KINDS, STATE, REASONS, getSuspension, list, forGame, suspendedPlayerIds, currentByPlayer, currentByStaff, forPlayer,
  decorateRoster, decorateStaff, gameNote, create, edit, lift, rescind, reinstate, remove, followTrade, reviewQueue,
  dismissReview, byEvent, flagged,
};
