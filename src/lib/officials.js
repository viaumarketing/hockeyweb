'use strict';
// Officials: the league's referees and linesmen, the crew that works each game, the game sheet
// signed at the end of a game, and the reports officials write about incidents.
//
// The game sheet: once a game is final, a coach of each team and the referee sign it in the
// scorekeeper console. The referee signs last, and that makes the result official: from then on
// only the league office can change the game (auth.resultLock). The office can also make a game
// official without signatures (a paper game sheet), or clear the signatures so it is signed again.
// Reopening a game, or putting it back to scheduled, postponed or cancelled, clears them (games.js).
//
// A signature is drawn on the screen and kept as SVG path data: moves and lines between whole-number
// points in a 600 by 200 box. It is checked strictly when saved, so it can be drawn back safely. Only
// league staff see signatures; the public game page says who signed, not what the signature looks like.
//
// Incident reports go to the league's discipline review, next to the penalties waiting there, and the
// league's admins get an alert. A report stays there until the league suspends someone for it or
// decides that no suspension is needed.

const { all, get, run, tx, insert, update } = require('../db');
const { getSettings, currentSeason } = require('./settings');
const fmt = require('./format');
const st = require('./stats');
const live = require('./live');

const ROLES = { referee: 'Referee', linesman: 'Linesman' };
const PLURAL = { referee: 'Referees', linesman: 'Linesmen' };
const SIDES = ['away', 'home', 'referee'];
const PLACES = { referee: 2, linesman: 2 };   // places on a crew: two referees and two linesmen at most
// what a report is about: the console offers these (the office can type another)
const KINDS = ['Fight', 'Abuse of an official', 'Match penalty', 'Gross misconduct', 'Game misconduct', 'Injury', 'Team staff or bench', 'Spectators', 'Other'];
const SIG_MAX = 40000;
const SIG_RE = /^(?:M\d{1,3} \d{1,3}(?:L\d{1,3} \d{1,3})*)+$/;
const APART = 180;   // minutes between two games an official works on the same day

function err(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const str = v => (v == null ? '' : String(v).trim());
const nul = (v, max) => str(v).slice(0, max) || null;
const oneLine = (v, max) => str(v).replace(/\s+/g, ' ').slice(0, max);
const toId = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const yes = v => v === true || v === 1 || v === '1' || v === 'on';
const today = () => fmt.todayISO(getSettings().timezone);
const minutes = t => (/^\d{2}:\d{2}$/.test(t || '') ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null);
// two games the same day too close together for one official (a game with no time is close to any)
const close = (a, b) => a.date === b.date && (minutes(a.time) == null || minutes(b.time) == null || Math.abs(minutes(a.time) - minutes(b.time)) < APART);

function getGame(id) {
  const g = get('SELECT * FROM games WHERE id = ?', Number(id));
  if (!g) throw err('Game not found', 404);
  return g;
}

// ---------------------------------------------------------------------------
// The league's officials
// ---------------------------------------------------------------------------
const decorate = o => (o ? { ...o, name: `${o.first_name} ${o.last_name}`, roleName: ROLES[o.role] || 'Official' } : null);

function getOfficial(id) {
  const o = decorate(get('SELECT * FROM officials WHERE id = ?', Number(id)));
  if (!o) throw err('Official not found', 404);
  return o;
}

function fields(b, cur = {}) {
  const first = oneLine(b.first_name, 60), last = oneLine(b.last_name, 60);
  if (!first || !last) throw err("Type the official's first and last name");
  const email = str(b.email).slice(0, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw err("That email address doesn't look right");
  const number = str(b.number).replace(/^#/, '');
  if (number && !/^\d{1,3}$/.test(number)) throw err('A sweater number is 1 to 3 digits');
  return {
    first_name: first, last_name: last, role: ROLES[b.role] ? b.role : (cur.role || 'referee'),
    number: number || null, email: email || null, phone: nul(b.phone, 40), level: nul(b.level, 60), notes: nul(b.notes, 2000),
    // the edit form shows the box (a box not ticked isn't sent); a new official is active
    active: b.active_shown ? (yes(b.active) ? 1 : 0) : (cur.active ?? 1),
  };
}

// Two officials with the same name are told apart by their sweater numbers
function sameName(f, exceptId) {
  const twins = all('SELECT * FROM officials WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?) AND id != ?', f.first_name, f.last_name, exceptId || 0);
  if (twins.some(o => !o.number || !f.number || o.number === f.number)) {
    throw err(`There's already an official named ${f.first_name} ${f.last_name}. Give each one a sweater number to tell them apart.`);
  }
}

function create(b) {
  const f = fields(b);
  sameName(f);
  return insert('officials', { ...f, created_at: Date.now() });
}

function edit(id, b) {
  const o = getOfficial(id);
  const f = fields(b, o);
  sameName(f, o.id);
  update('officials', o.id, f);
}

// Only someone who never worked a game goes; the others stay for the record, made inactive
function remove(id) {
  const o = getOfficial(id);
  const worked = get(`SELECT COUNT(*) AS n FROM game_officials x JOIN games g ON g.id = x.game_id WHERE x.official_id = ? AND g.status IN ('live', 'final')`, o.id).n
    + get('SELECT COUNT(*) AS n FROM game_signoffs WHERE official_id = ?', o.id).n
    + get('SELECT COUNT(*) AS n FROM incident_reports WHERE official_id = ?', o.id).n;
  if (worked) throw err(`${o.name} has worked games, so they stay on the list for the record. Make them inactive instead.`);
  run('DELETE FROM officials WHERE id = ?', o.id);   // and from the crews of games still to come
}

// Everyone, with the games they worked this season and the ones coming up
function list({ seasonId, activeOnly } = {}) {
  const sid = seasonId || (currentSeason() || {}).id || 0, d = today();
  return all(`SELECT o.*,
      (SELECT COUNT(*) FROM game_officials x JOIN games g ON g.id = x.game_id WHERE x.official_id = o.id AND g.season_id = ? AND g.status = 'final') AS worked,
      (SELECT COUNT(*) FROM game_officials x JOIN games g ON g.id = x.game_id WHERE x.official_id = o.id AND g.status IN ('scheduled', 'live') AND g.date >= ?) AS upcoming,
      (SELECT MIN(g.date) FROM game_officials x JOIN games g ON g.id = x.game_id WHERE x.official_id = o.id AND g.status IN ('scheduled', 'live') AND g.date >= ?) AS next_date
    FROM officials o ${activeOnly ? 'WHERE o.active = 1' : ''}
    ORDER BY o.active DESC, o.last_name COLLATE NOCASE, o.first_name COLLATE NOCASE, o.id`, sid, d, d).map(decorate);
}

// The games an official works in a season, with their role in each
function gamesFor(officialId, seasonId) {
  return st.decorateGames(all(`SELECT g.*, x.role AS crew_role FROM game_officials x JOIN games g ON g.id = x.game_id
    WHERE x.official_id = ? AND g.season_id = ? AND g.status != 'cancelled' ORDER BY g.date, g.time, g.id`, Number(officialId), seasonId || 0));
}

// The one official with this name, if there is exactly one
function byName(name) {
  const n = oneLine(name, 80).toLowerCase();
  if (!n) return null;
  const hits = all('SELECT * FROM officials').filter(o => `${o.first_name} ${o.last_name}`.toLowerCase() === n);
  return hits.length === 1 ? hits[0] : null;
}

// ---------------------------------------------------------------------------
// Crews
// ---------------------------------------------------------------------------
// game id -> its crew: [{ ...official, crew_role, slot }], referees first
function crews(gameIds) {
  const ids = [...new Set([].concat(gameIds).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  const m = new Map(ids.map(id => [id, []]));
  if (!ids.length) return m;
  const rows = all(`SELECT x.game_id, x.role AS crew_role, x.slot, o.* FROM game_officials x JOIN officials o ON o.id = x.official_id
    WHERE x.game_id IN (SELECT value FROM json_each(?))
    ORDER BY x.game_id, CASE x.role WHEN 'referee' THEN 0 ELSE 1 END, x.slot, o.last_name COLLATE NOCASE`, JSON.stringify(ids));
  for (const r of rows) m.get(r.game_id).push(decorate(r));
  return m;
}
const crew = gameId => crews([gameId]).get(Number(gameId)) || [];

// { referee: [id or null, ...], linesman: [...] }, a place for each official the crew can have
function places(list) {
  const out = {};
  for (const role of Object.keys(ROLES)) {
    const ids = list.filter(o => o.crew_role === role).map(o => o.id);
    out[role] = Array.from({ length: Math.max(PLACES[role], ids.length) }, (_, i) => ids[i] || null);
  }
  return out;
}

// For the game page and the API: { referees: ['Pat Lee (#12)'], linesmen: [...] }
function crewNames(list) {
  const names = role => list.filter(o => o.crew_role === role).map(o => (o.number ? `${o.name} (#${o.number})` : o.name));
  return { referees: names('referee'), linesmen: names('linesman') };
}

// The office sets a game's crew: { referee: [id, id], linesman: [id, id] }. Empty places are left out.
// Answers with the officials who also work another game close to this one that day.
function setCrew(gameId, want) {
  const g = getGame(gameId);
  const before = new Set(crew(g.id).map(o => o.id));
  const rows = [], seen = new Set();
  for (const role of Object.keys(ROLES)) {
    [].concat(want[role] || []).slice(0, 4).forEach((v, slot) => {
      const oid = toId(v);
      if (!oid) return;
      const o = decorate(get('SELECT * FROM officials WHERE id = ?', oid));
      if (!o) throw err('That official was not found');
      if (!o.active && !before.has(o.id)) throw err(`${o.name} is inactive. Make them active again to give them games.`);
      if (seen.has(o.id)) throw err(`${o.name} is in two places on the same crew`);
      seen.add(o.id);
      rows.push({ official_id: o.id, role, slot: rows.filter(r => r.role === role).length });
    });
  }
  tx(() => {
    run('DELETE FROM game_officials WHERE game_id = ?', g.id);
    for (const r of rows) insert('game_officials', { game_id: g.id, ...r });
  });
  return conflicts(g.id);
}

// "Pat Lee also works CAL at VAN at 7:30 PM": crew members with another game close to this one that day
function conflicts(gameId) {
  const g = getGame(gameId);
  const tm = st.teamsMap().map, abbr = id => (tm.get(id) || {}).abbr || '?';
  return all(`SELECT o.first_name, o.last_name, h.date, h.time, h.home_team_id, h.away_team_id FROM game_officials x
      JOIN game_officials y ON y.official_id = x.official_id AND y.game_id != x.game_id
      JOIN games h ON h.id = y.game_id JOIN officials o ON o.id = x.official_id
    WHERE x.game_id = ? AND h.date = ? AND h.status != 'cancelled' AND h.auto_cancelled = 0
    ORDER BY o.last_name, h.time`, g.id, g.date)
    .filter(h => close(g, h))
    .map(h => `${h.first_name} ${h.last_name} also works ${abbr(h.away_team_id)} at ${abbr(h.home_team_id)}${h.time ? ` at ${fmt.fmtTime(h.time)}` : ''}`);
}

// For the assignment page: the officials on rows' crews who work two games close together.
// rows: [{ id, date, time, places }]; answers a set of "gameId:officialId".
function clashes(rows) {
  const out = new Set(), seen = [];
  for (const r of rows) {
    for (const oid of Object.values(r.places).flat().filter(Boolean)) {
      for (const s of seen) if (s.oid === oid && close(s.r, r)) { out.add(`${r.id}:${oid}`); out.add(`${s.r.id}:${oid}`); }
      seen.push({ oid, r });
    }
  }
  return out;
}

// Fill the empty places on rows' crews (in date order): someone of the right role who is free that
// day, with the fewest games so far. load: official id -> games already given this season.
// Changes rows' places; answers the places it filled.
function suggest(rows, officials, load) {
  const busy = new Map();   // official id -> the games they work among rows
  const work = (oid, r) => { if (!busy.has(oid)) busy.set(oid, []); busy.get(oid).push(r); };
  for (const r of rows) for (const oid of Object.values(r.places).flat().filter(Boolean)) work(oid, r);
  const free = (oid, r) => !(busy.get(oid) || []).some(b => close(b, r));
  // the same load and no other reason to choose: mix who works with whom
  const mix = (oid, gid) => ((oid * 2654435761 + gid * 40503) >>> 0) % 1009;
  const filled = [];
  for (const r of rows) {
    const onCrew = new Set(Object.values(r.places).flat().filter(Boolean));
    for (const role of Object.keys(ROLES)) {
      r.places[role].forEach((cur, slot) => {
        if (cur) return;
        const pick = officials.filter(o => o.active && o.role === role && !onCrew.has(o.id) && free(o.id, r))
          .sort((a, b) => (load.get(a.id) || 0) - (load.get(b.id) || 0) || mix(a.id, r.id) - mix(b.id, r.id) || a.id - b.id)[0];
        if (!pick) return;
        r.places[role][slot] = pick.id;
        onCrew.add(pick.id);
        work(pick.id, r);
        load.set(pick.id, (load.get(pick.id) || 0) + 1);
        filled.push({ gameId: r.id, role, slot, officialId: pick.id });
      });
    }
  }
  return filled;
}

// official id -> the games they are given in a season (cancelled ones aside)
function loads(seasonId) {
  return new Map(all(`SELECT x.official_id, COUNT(*) AS n FROM game_officials x JOIN games g ON g.id = x.game_id
    WHERE g.season_id = ? AND g.status != 'cancelled' GROUP BY x.official_id`, seasonId || 0).map(r => [r.official_id, r.n]));
}

// ---------------------------------------------------------------------------
// The signed game sheet
// ---------------------------------------------------------------------------
function signoffs(gameId) {
  const out = { away: null, home: null, referee: null };
  for (const r of all('SELECT * FROM game_signoffs WHERE game_id = ?', Number(gameId))) out[r.side] = r;
  return out;
}

// What the office and the game page show: who signed, and whether the result is official
function sheet(g) {
  const so = signoffs(g.id);
  return { official: !!g.official_at, at: g.official_at || null, so, signed: SIDES.filter(s => so[s]).length, byOffice: !!g.official_at && !so.referee };
}

function signature(v) {
  const s = str(v);
  if (!s) return null;
  if (s.length > SIG_MAX || !SIG_RE.test(s) || !s.includes('L')) throw err("The signature didn't come through. Clear it and sign again.");
  return s;
}

// b: { side: away | home | referee, name, title, staff_id (a coach), official_id (the referee),
// signature (path data) or typed: 1 (signed with the typed name) }
function sign(gameId, b, user) {
  const g = getGame(gameId);
  const side = SIDES.includes(b.side) ? b.side : null;
  if (!side) throw err('Choose who is signing');
  if (g.status !== 'final') throw err('The game sheet is signed once the game is final');
  if (g.official_at) throw err('The game sheet is already signed and official');
  let name = oneLine(b.name, 80), title = nul(oneLine(b.title, 60), 60), staffId = null, officialId = null;
  if (side === 'referee') {
    const o = toId(b.official_id) ? get('SELECT * FROM officials WHERE id = ?', toId(b.official_id)) : byName(name);
    if (b.official_id && !o) throw err('That official was not found');
    if (o) { officialId = o.id; name = `${o.first_name} ${o.last_name}`; }
    title = title || 'Referee';
  } else if (b.staff_id) {
    const s = get('SELECT * FROM staff WHERE id = ? AND team_id = ?', toId(b.staff_id), side === 'home' ? g.home_team_id : g.away_team_id);
    if (!s) throw err("That person isn't on the team's staff");
    staffId = s.id;
    name = s.name;
    title = title || s.role;
  }
  if (name.length < 2) throw err(side === 'referee' ? "Type the referee's name" : 'Type the name of the person signing');
  const sig = signature(b.signature);
  if (!sig && !yes(b.typed)) throw err('Sign in the box, or sign with the typed name');
  const now = Date.now(), by = user ? user.id : null;
  tx(() => {
    run(`INSERT OR REPLACE INTO game_signoffs (game_id, side, name, title, official_id, staff_id, signature, signed_at, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, g.id, side, name, title, officialId, staffId, sig, now, by);
    if (side === 'referee') run('UPDATE games SET official_at = ?, official_by = ? WHERE id = ?', now, by, g.id);
  });
  live.publish(g.id);
}

// A coach's signature taken back before the referee signs
function unsign(gameId, side) {
  const g = getGame(gameId);
  if (!SIDES.includes(side)) throw err('Choose whose signature to take off');
  if (g.official_at) throw err('The game sheet is signed and official. Only the league office can clear the signatures.');
  run('DELETE FROM game_signoffs WHERE game_id = ? AND side = ?', g.id, side);
  live.publish(g.id);
}

// The office: official without signatures (a game sheet signed on paper)
function makeOfficial(gameId, user) {
  const g = getGame(gameId);
  if (g.status !== 'final') throw err('Only a final game can be made official');
  if (g.official_at) return;
  run('UPDATE games SET official_at = ?, official_by = ? WHERE id = ?', Date.now(), user ? user.id : null, g.id);
  live.publish(g.id);
}

// The office: signatures off and the result no longer official, so the sheet can be signed again
function clearSheet(gameId) {
  const g = getGame(gameId);
  tx(() => {
    run('DELETE FROM game_signoffs WHERE game_id = ?', g.id);
    run('UPDATE games SET official_at = NULL, official_by = NULL WHERE id = ?', g.id);
  });
  live.publish(g.id);
}

// Final games from the last few days whose sheet isn't official yet, when the league signs game
// sheets (it has officials, or has signed one)
function awaitingSignoff({ days = 7 } = {}) {
  if (!get('SELECT 1 AS x FROM officials WHERE active = 1 UNION ALL SELECT 1 FROM game_signoffs LIMIT 1')) return [];
  const t = today();
  return st.decorateGames(all(`SELECT * FROM games WHERE status = 'final' AND official_at IS NULL AND date >= ? AND date <= ?
    ORDER BY date DESC, time DESC, id DESC LIMIT 50`, fmt.addDays(t, -days), t));
}

// ---------------------------------------------------------------------------
// Incident reports
// ---------------------------------------------------------------------------
// still waiting for the league: open, or its suspension was deleted
const OPEN = "(r.status = 'open' OR (r.decision = 'suspension' AND r.suspension_id IS NULL))";

// b: { kind, body, reporter or official_id, and who it is about: player_id, staff_id, team_id or
// person_name; event_id: the penalty it is about }
function fileReport(gameId, b, user) {
  const g = getGame(gameId);
  if (g.status !== 'live' && g.status !== 'final') throw err('A report is written once the game has started');
  const kind = oneLine(b.kind, 60);
  if (!kind) throw err('Choose what the report is about');
  const body = str(b.body).replace(/\r\n?/g, '\n').slice(0, 5000);
  if (body.length < 10) throw err('Write what happened');
  const both = [g.home_team_id, g.away_team_id];
  let teamId = toId(b.team_id), playerId = null, staffId = null, person = nul(oneLine(b.person_name, 80), 80);
  if (teamId && !both.includes(teamId)) throw err('That team is not in this game');
  if (toId(b.player_id)) {
    const pid = toId(b.player_id);
    const r = get('SELECT team_id FROM game_lineups WHERE game_id = ? AND player_id = ?', g.id, pid)
      || get('SELECT team_id FROM roster WHERE season_id = ? AND player_id = ? AND team_id IN (?, ?) ORDER BY id DESC LIMIT 1', g.season_id, pid, ...both);
    if (!r) throw err('That player is not on either team');
    const p = get('SELECT first_name, last_name FROM players WHERE id = ?', pid);
    playerId = pid; teamId = r.team_id; person = `${p.first_name} ${p.last_name}`;
  } else if (toId(b.staff_id)) {
    const s = get('SELECT * FROM staff WHERE id = ? AND team_id IN (?, ?)', toId(b.staff_id), ...both);
    if (!s) throw err("That person isn't on either team's staff");
    staffId = s.id; teamId = s.team_id; person = s.name;
  }
  let eventId = null;
  if (toId(b.event_id)) {
    const e = get("SELECT * FROM game_events WHERE id = ? AND game_id = ? AND type = 'penalty'", toId(b.event_id), g.id);
    if (!e) throw err('That penalty is not in this game');
    if ((playerId || staffId) && (e.team_id !== teamId || (playerId && e.player_id && e.player_id !== playerId) || (staffId && e.player_id))) {
      throw err("That penalty is someone else's");
    }
    if (!playerId && !staffId && e.player_id) {
      const p = get('SELECT first_name, last_name FROM players WHERE id = ?', e.player_id);
      playerId = e.player_id;
      if (p) person = `${p.first_name} ${p.last_name}`;
    }
    eventId = e.id;
    teamId = e.team_id;
  }
  const o = toId(b.official_id) ? get('SELECT * FROM officials WHERE id = ?', toId(b.official_id)) : byName(b.reporter);
  if (b.official_id && !o) throw err('That official was not found');
  const reporter = o ? `${o.first_name} ${o.last_name}` : oneLine(b.reporter, 80);
  if (reporter.length < 2) throw err('Who is writing the report?');
  const id = insert('incident_reports', {
    game_id: g.id, event_id: eventId, team_id: teamId, player_id: playerId, staff_id: staffId, person_name: person,
    kind, body, reporter, official_id: o ? o.id : null, created_by: user ? user.id : null, created_at: Date.now(),
  });
  require('./notify').report(id, user);
  return id;
}

function decorateReport(r) {
  const tm = st.teamsMap().map;
  const team = r.team_id ? tm.get(r.team_id) : null;
  const home = tm.get(r.home_team_id), away = tm.get(r.away_team_id);
  const ev = r.event_id ? get('SELECT * FROM game_events WHERE id = ?', r.event_id) : null;
  return {
    ...r, team, home, away, opp: team ? (team.id === r.home_team_id ? away : home) : null,
    open: r.status === 'open' || (r.decision === 'suspension' && !r.suspension_id),
    about: r.person_name || (team ? `${team.city} ${team.name}` : 'Nobody in particular'),
    penalty: ev ? { ...ev, periodLabel: fmt.periodLabel(ev.period, r.game_type), time: fmt.mmss(ev.elapsed) } : null,
    excerpt: r.body.length > 160 ? `${r.body.slice(0, 157).trimEnd()}…` : r.body,
  };
}

const REPORT_SQL = `SELECT r.*, g.date, g.time, g.game_type, g.season_id, g.home_team_id, g.away_team_id, g.status AS game_status
  FROM incident_reports r JOIN games g ON g.id = r.game_id`;

function reports({ open, gameId, limit = 200 } = {}) {
  const where = [], p = [];
  if (open) where.push(OPEN);
  if (gameId) { where.push('r.game_id = ?'); p.push(Number(gameId)); }
  return all(`${REPORT_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY g.date DESC, r.created_at DESC LIMIT ?`, ...p, limit).map(decorateReport);
}

function getReport(id) {
  const r = get(`${REPORT_SQL} WHERE r.id = ?`, Number(id));
  if (!r) throw err('Report not found', 404);
  return decorateReport(r);
}

const openCount = () => get(`SELECT COUNT(*) AS n FROM incident_reports r WHERE ${OPEN}`).n;

// The league decided: no suspension. The penalty the report is about leaves the review list too.
function closeReport(id, note, user) {
  const r = getReport(id);
  const by = user ? user.id : null;
  tx(() => {
    run(`UPDATE incident_reports SET status = 'closed', decision = 'none', suspension_id = NULL, decision_note = ?, decided_by = ?, decided_at = ? WHERE id = ?`,
      nul(note, 500), by, Date.now(), r.id);
    if (r.event_id && !get('SELECT 1 FROM suspensions WHERE event_id = ?', r.event_id)) {
      run("INSERT OR IGNORE INTO penalty_reviews (event_id, decided_by, note) VALUES (?, ?, 'Reviewed with the official''s report')", r.event_id, by);
    }
  });
}

// A suspension came out of it
function linkSuspension(id, suspensionId, user) {
  const r = getReport(id);
  run(`UPDATE incident_reports SET status = 'closed', decision = 'suspension', suspension_id = ?, decision_note = NULL, decided_by = ?, decided_at = ? WHERE id = ?`,
    Number(suspensionId), user ? user.id : null, Date.now(), r.id);
}

// Back to the review list
function reopenReport(id) {
  const r = getReport(id);
  run(`UPDATE incident_reports SET status = 'open', decision = NULL, suspension_id = NULL, decision_note = NULL, decided_by = NULL, decided_at = NULL WHERE id = ?`, r.id);
}

function removeReport(id) {
  const r = getReport(id);
  run('DELETE FROM incident_reports WHERE id = ?', r.id);
}

// A signature-like scribble of a name (path data like a drawn one), for the demo league
function scribble(name, random = Math.random) {
  const r = (a, b) => a + Math.floor(random() * (b - a + 1));
  const at = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  const letters = String(name || '').normalize('NFD').replace(/[^A-Za-z]/g, '').slice(0, 16) || 'X';
  let x = r(30, 60);
  const y = r(105, 125), pts = [[x, y]];
  for (const ch of letters) {
    const h = ch === ch.toUpperCase() ? r(55, 75) : r(22, 42), w = r(16, 28);
    pts.push([x + w * 0.25, y - h], [x + w * 0.55, y - h * 0.45], [x + w * 0.4, y + r(2, 12)], [x + w, y - r(0, 10)]);
    x += w;
  }
  const line = list => list.map(([a, b], i) => `${i ? 'L' : 'M'}${at(a, 600)} ${at(b, 200)}`).join('');
  return line(pts) + line([[r(30, 60), y + r(28, 38)], [Math.min(580, x + r(-20, 30)), y + r(18, 30)]]);
}

module.exports = {
  ROLES, PLURAL, SIDES, PLACES, KINDS, getOfficial, create, edit, remove, list, gamesFor, byName,
  crews, crew, places, crewNames, setCrew, conflicts, clashes, suggest, loads,
  signoffs, sheet, signature, sign, unsign, makeOfficial, clearSheet, awaitingSignoff,
  fileReport, reports, getReport, openCount, closeReport, linkSuspension, reopenReport, removeReport, scribble,
};
