'use strict';
// Teams' home dates: the ice each team has booked for the season. The schedule generator picks an
// opponent for every home date (see schedule.fromHomeDates).
const { all, get, run, tx, insert } = require('../db');
const { addDays, dayOfWeek } = require('./format');
const { getSettings, setSettings } = require('./settings');
const schedule = require('./schedule');
const st = require('./stats');

const bad = msg => { const e = new Error(msg); e.status = 400; return e; };
const str = v => (v == null ? '' : String(v).trim());
const ISO = /^\d{4}-\d{2}-\d{2}$/;

// ---- matchups (how many times teams meet), kept between visits to the generator ----
function getMatchups(s = getSettings()) {
  let m = null;
  try { m = s.schedule_matchups ? JSON.parse(s.schedule_matchups) : null; } catch { m = null; }
  return schedule.normalizeMatchups(m);
}
function saveMatchups(m) {
  const n = schedule.normalizeMatchups(m);
  setSettings({ schedule_matchups: JSON.stringify(n) });
  return n;
}

// ---- parsing ----
// "19:30", "7:30 PM", "7:30pm", "7pm" -> "19:30"; '' -> null
function parseTime(v) {
  const s = str(v).toLowerCase().replace(/\./g, '');
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) throw bad(`"${v}" isn't a time. Use 19:30 or 7:30 PM.`);
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]) { const pm = m[3][0] === 'p'; if (h < 1 || h > 12) throw bad(`"${v}" isn't a time.`); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
  if (h > 23 || min > 59) throw bad(`"${v}" isn't a time.`);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}
function parseDate(v) {
  const s = str(v).replace(/\//g, '-');
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}
// One date per line (or separated by commas), each with an optional time: "2026-10-03 7:30 PM".
function parseList(text, defTime) {
  const out = [], errors = [];
  for (const raw of String(text || '').split(/[\n,;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\S+)(?:\s+(.+))?$/);
    const date = parseDate(m[1]);
    if (!date) { errors.push(line); continue; }
    try { out.push({ date, time: m[2] ? parseTime(m[2]) : defTime || null }); } catch { errors.push(line); }
  }
  return { rows: out, errors };
}
// Every <weekday> from..to, except skipped dates.
function weekly({ weekday, from, to, time, skip }) {
  const wd = Number(weekday);
  if (!(wd >= 0 && wd <= 6)) throw bad('Choose a day of the week.');
  if (!ISO.test(from || '') || !ISO.test(to || '')) throw bad('Choose the first and last dates.');
  if (to < from) throw bad('The last date is before the first.');
  const no = new Set(String(skip || '').split(/[\s,;]+/).map(parseDate).filter(Boolean));
  const out = [];
  for (let d = from; d <= to && out.length < 200; d = addDays(d, 1)) if (dayOfWeek(d) === wd && !no.has(d)) out.push({ date: d, time: time || null });
  if (!out.length) throw bad('No dates match.');
  return out;
}

// ---- reading ----
function list(seasonId, teamId) {
  const rows = all(`SELECT * FROM home_dates WHERE season_id = ? ${teamId ? 'AND team_id = ?' : ''} ORDER BY date, team_id`, ...(teamId ? [seasonId, teamId] : [seasonId]));
  if (!rows.length) return rows;
  const games = all(`SELECT id, date, time, home_team_id, away_team_id, status FROM games WHERE season_id = ? AND status != 'cancelled' AND game_type != 'playoff'`, seasonId);
  const byTeamDay = new Map();
  for (const g of games) for (const t of [g.home_team_id, g.away_team_id]) byTeamDay.set(`${t}:${g.date}`, g);
  const teams = st.teamsMap().map;
  return rows.map(r => {
    const g = byTeamDay.get(`${r.team_id}:${r.date}`);
    const game = g ? { id: g.id, home: g.home_team_id === r.team_id, opp: teams.get(g.home_team_id === r.team_id ? g.away_team_id : g.home_team_id), status: g.status, time: g.time } : null;
    return { ...r, team: teams.get(r.team_id), opponent: r.opponent_id ? teams.get(r.opponent_id) : null, game };
  });
}

// Per team: home dates entered and home games needed under the matchups.
function summary(seasonId, matchups = getMatchups()) {
  const teams = st.teamsMap().rows.filter(t => t.active);
  const needs = schedule.teamNeeds(teams, matchups);
  const counts = new Map(all(`SELECT team_id, COUNT(*) AS n, MIN(date) AS first, MAX(date) AS last, SUM(opponent_id IS NOT NULL) AS fixed
    FROM home_dates WHERE season_id = ? GROUP BY team_id`, seasonId).map(r => [r.team_id, r]));
  const used = new Map(all(`SELECT h.team_id, COUNT(*) AS n FROM home_dates h JOIN games g ON g.season_id = h.season_id AND g.home_team_id = h.team_id AND g.date = h.date
    AND g.status != 'cancelled' AND g.game_type != 'playoff' WHERE h.season_id = ? GROUP BY h.team_id`, seasonId).map(r => [r.team_id, r.n]));
  return teams.map(t => {
    const c = counts.get(t.id) || { n: 0, first: null, last: null, fixed: 0 };
    const nd = needs.get(t.id);
    const status = !c.n ? 'none' : c.n < nd.homeMin ? 'short' : c.n > nd.homeMax ? 'extra' : 'ok';
    return { team: t, dates: c.n, first: c.first, last: c.last, fixed: c.fixed || 0, scheduled: used.get(t.id) || 0, need: nd, status,
      short: Math.max(0, nd.homeMin - c.n), extra: Math.max(0, c.n - nd.homeMax) };
  });
}

// The home dates the generator works from.
function slotsFor(seasonId, teamIds) {
  const ids = new Set(teamIds.map(Number));
  return all('SELECT id, team_id, date, time, venue, opponent_id FROM home_dates WHERE season_id = ? ORDER BY date', seasonId).filter(r => ids.has(r.team_id));
}

// ---- writing ----
function checkTeam(teamId) {
  const t = st.teamsMap().map.get(Number(teamId));
  if (!t) throw bad('Choose a team.');
  return t;
}
function checkOpponent(teamId, opp) {
  if (!opp) return null;
  const o = st.teamsMap().map.get(Number(opp));
  if (!o) throw bad('Unknown opponent.');
  if (o.id === Number(teamId)) throw bad("A team can't play itself.");
  return o.id;
}

// Add dates for a team; dates it already has are left as they are.
function add(seasonId, teamId, rows, { venue } = {}) {
  const t = checkTeam(teamId);
  let added = 0, existing = 0;
  tx(() => {
    for (const r of rows) {
      if (get('SELECT 1 FROM home_dates WHERE season_id = ? AND team_id = ? AND date = ?', seasonId, t.id, r.date)) { existing++; continue; }
      insert('home_dates', { season_id: seasonId, team_id: t.id, date: r.date, time: r.time || null, venue: str(r.venue || venue) || null,
        opponent_id: checkOpponent(t.id, r.opponent_id), notes: str(r.notes) || null });
      added++;
    }
  });
  return { added, existing };
}

// Save the edited table of a team's dates: [{ id, date, time, venue, opponent_id, notes }]
function saveRows(seasonId, teamId, rows) {
  const t = checkTeam(teamId);
  const dates = new Set();
  const clean = rows.map(r => {
    const date = parseDate(r.date);
    if (!date) throw bad(`"${r.date}" isn't a date.`);
    if (dates.has(date)) throw bad(`${date} is listed twice.`);
    dates.add(date);
    return { id: Number(r.id), date, time: parseTime(r.time), venue: str(r.venue) || null, opponent_id: checkOpponent(t.id, r.opponent_id), notes: str(r.notes).slice(0, 200) || null };
  });
  tx(() => {
    // free the dates first so moving one date onto another's old day doesn't collide
    for (const r of clean) run("UPDATE home_dates SET date = 'x' || id WHERE id = ? AND season_id = ? AND team_id = ?", r.id, seasonId, t.id);
    for (const r of clean) {
      if (get('SELECT 1 FROM home_dates WHERE season_id = ? AND team_id = ? AND date = ? AND id != ?', seasonId, t.id, r.date, r.id)) throw bad(`${r.date} is listed twice.`);
      run('UPDATE home_dates SET date = ?, time = ?, venue = ?, opponent_id = ?, notes = ? WHERE id = ? AND season_id = ? AND team_id = ?',
        r.date, r.time, r.venue, r.opponent_id, r.notes, r.id, seasonId, t.id);
    }
  });
  return clean.length;
}

function remove(id, teamId) {
  return run('DELETE FROM home_dates WHERE id = ? AND team_id = ?', Number(id), Number(teamId)).changes;
}
function clear(seasonId, teamId) {
  return run('DELETE FROM home_dates WHERE season_id = ? AND team_id = ?', seasonId, Number(teamId)).changes;
}

// CSV with columns team, date, time, venue (or arena), opponent (or visitor), notes. onlyTeam: a
// team manager imports their own team's dates (the team column can be left out).
function importCsv(seasonId, text, onlyTeam) {
  const rows = require('./csv').parseObjects(text);
  const teams = st.teamsMap().rows;
  const find = v => {
    const x = str(v).toLowerCase();
    return x ? teams.find(t => [t.abbr, t.slug, t.name, t.city, `${t.city} ${t.name}`].some(k => String(k || '').toLowerCase() === x)) : null;
  };
  const errors = [];
  let added = 0, updated = 0;
  tx(() => {
    rows.forEach((r, i) => {
      const line = i + 2;
      const team = onlyTeam ? (r.team && find(r.team) && find(r.team).id !== onlyTeam ? null : teams.find(t => t.id === onlyTeam)) : find(r.team || r.home);
      const date = parseDate(r.date);
      let time = null;
      try { time = parseTime(r.time); } catch { errors.push(line); return; }
      const oppName = r.opponent || r.visitor || r.away || '';
      const opp = oppName ? find(oppName) : null;
      if (!team || !date || (oppName && (!opp || opp.id === team.id))) { errors.push(line); return; }
      const cur = get('SELECT id FROM home_dates WHERE season_id = ? AND team_id = ? AND date = ?', seasonId, team.id, date);
      const f = { time, venue: str(r.venue || r.arena) || null, opponent_id: opp ? opp.id : null, notes: str(r.notes) || null };
      if (cur) { run('UPDATE home_dates SET time = ?, venue = COALESCE(?, venue), opponent_id = ?, notes = COALESCE(?, notes) WHERE id = ?', f.time, f.venue, f.opponent_id, f.notes, cur.id); updated++; }
      else { insert('home_dates', { season_id: seasonId, team_id: team.id, date, ...f }); added++; }
    });
  });
  return { added, updated, errors };
}

function exportCsv(seasonId, teamId) {
  const rows = list(seasonId, teamId);
  return require('./csv').stringify(['team', 'date', 'time', 'venue', 'opponent', 'notes', 'scheduled'],
    rows.map(r => [r.team ? r.team.abbr : '', r.date, r.time || '', r.venue || '', r.opponent ? r.opponent.abbr : '', r.notes || '',
      r.game ? `${r.game.home ? 'vs' : 'at'} ${r.game.opp ? r.game.opp.abbr : ''}` : '']));
}

module.exports = { getMatchups, saveMatchups, parseTime, parseDate, parseList, weekly, list, summary, slotsFor, add, saveRows, remove, clear, importCsv, exportCsv };
