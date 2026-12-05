'use strict';
// Playoffs: the league's format (who qualifies, how teams are seeded, rounds and series
// lengths), the bracket built from the standings, and series results from the games.
//
// Format (setting playoff_format, JSON):
//   qualify        division | conference | league | wildcard
//   per_group      teams per division (division, wildcard) or conference (conference)
//   total          teams in the league (league)
//   wildcards      wild cards per conference, or league-wide without conferences (wildcard)
//   bracket        division | conference | league: where teams play each other until one is left
//   winners_first  division winners get the top seeds when the bracket is wider than a division
//   reseed         after each round the best seed left plays the lowest
//   home           home-ice pattern for the higher seed
//   rounds         [{ name, best_of }] for each round, first round first
//
// Once the playoffs start, the format is saved with them, so later changes don't affect them.

const { all, get, run, insert, tx, seasonVersion } = require('../db');
const { getSettings, setSettings } = require('./settings');
const { addDays, todayISO } = require('./format');
const st = require('./stats');

const QUALIFY = {
  division: 'Top teams in each division',
  conference: 'Top teams in each conference',
  league: 'Top teams in the league',
  wildcard: 'Division leaders plus wild cards',
};
const SCOPES = { division: 0, conference: 1, league: 2 };
const HOME = {
  '2-2-1-1-1': { label: '2-2-1-1-1 (games 1, 2, 5 and 7 at the higher seed)', seq: { 5: 'HHLLH', 7: 'HHLLHLH', 9: 'HHLLHLHLH' } },
  '2-3-2': { label: '2-3-2 (games 1, 2, 6 and 7 at the higher seed)', seq: { 5: 'HHLLH', 7: 'HHLLLHH', 9: 'HHLLLHHLH' } },
  alt: { label: 'Alternate (games 1, 3, 5 and 7 at the higher seed)', seq: {} },
};
const BEST_OF = [1, 3, 5, 7, 9];
const DEFAULT_FORMAT = { qualify: 'division', per_group: 4, total: 8, wildcards: 2, bracket: 'division', winners_first: false, reseed: false, home: '2-2-1-1-1', rounds: [] };

function bad(msg) { const e = new Error(msg); e.status = 400; return e; }
const int = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const ordinal = n => { const sfx = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (sfx[(v - 20) % 10] || sfx[v] || sfx[0]); };

function normalize(f) {
  f = { ...DEFAULT_FORMAT, ...(f || {}) };
  const out = {
    qualify: QUALIFY[f.qualify] ? f.qualify : 'division',
    per_group: int(f.per_group, 1, 16, 4),
    total: int(f.total, 2, 32, 8),
    wildcards: int(f.wildcards, 0, 8, 2),
    bracket: SCOPES[f.bracket] != null ? f.bracket : 'division',
    winners_first: f.winners_first === true || f.winners_first === 1 || f.winners_first === '1',
    reseed: f.reseed === true || f.reseed === 1 || f.reseed === '1',
    home: HOME[f.home] ? f.home : '2-2-1-1-1',
    rounds: Array.isArray(f.rounds) ? f.rounds.slice(0, 8).map(r => ({ name: String((r && r.name) || '').trim().slice(0, 40), best_of: BEST_OF.includes(Number(r && r.best_of)) ? Number(r.best_of) : 7 })) : [],
  };
  return out;
}

function getFormat(s = getSettings()) {
  let f = null;
  try { f = s.playoff_format ? JSON.parse(s.playoff_format) : null; } catch { f = null; }
  return normalize(f);
}
function saveFormat(f) { setSettings({ playoff_format: JSON.stringify(normalize(f)) }); }

// ---------------------------------------------------------------------------
// Who qualifies and how they are seeded (from the standings)
// ---------------------------------------------------------------------------
function plan(seasonId, format = getFormat()) {
  const sd = st.standings(seasonId);
  const hasConf = sd.hasConferences;
  const rankOf = new Map(sd.rows.map(r => [r.team.id, r.rank]));
  const divOf = new Map(), divPlace = new Map();
  for (const d of sd.byDivision) d.rows.forEach((r, i) => { divOf.set(r.team.id, d); divPlace.set(r.team.id, i + 1); });
  const confOf = new Map(), confPlace = new Map();
  for (const c of sd.byConference) c.rows.forEach((r, i) => { confOf.set(r.team.id, c); confPlace.set(r.team.id, i + 1); });

  // 1. who makes it
  const how = new Map();   // team id → reason
  const q = format.qualify;
  if (q === 'division' || q === 'wildcard') {
    for (const d of sd.byDivision) d.rows.slice(0, format.per_group).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in ${d.name}`));
  }
  if (q === 'conference') {
    for (const c of hasConf ? sd.byConference : [{ name: 'the league', rows: sd.rows }]) c.rows.slice(0, format.per_group).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in ${c.name}`));
  }
  if (q === 'league') sd.rows.slice(0, format.total).forEach((r, i) => how.set(r.team.id, `${ordinal(i + 1)} in the league`));
  if (q === 'wildcard') {
    for (const c of hasConf ? sd.byConference : [{ name: '', rows: sd.rows }]) {
      c.rows.filter(r => !how.has(r.team.id)).slice(0, format.wildcards).forEach((r, i) => how.set(r.team.id, `Wild card ${i + 1}${c.name ? ' · ' + c.name : ''}`));
    }
  }

  // 2. bracket groups: never narrower than where teams qualified
  const qScope = q === 'division' ? 0 : q === 'league' ? 2 : hasConf ? 1 : 2;
  let scope = Math.max(SCOPES[format.bracket], qScope);
  if (scope === 1 && !hasConf) scope = 2;
  const scopeName = ['division', 'conference', 'league'][scope];
  const source = scope === 0 ? sd.byDivision : scope === 1 ? sd.byConference : [{ key: 'league', name: '', rows: sd.rows }];
  const groups = [];
  for (const src of source) {
    let rows = src.rows.filter(r => how.has(r.team.id));
    if (!rows.length) continue;
    if (format.winners_first && scope > 0) {
      const leaders = rows.filter(r => divPlace.get(r.team.id) === 1);
      rows = [...leaders, ...rows.filter(r => !leaders.includes(r))];
    }
    groups.push({
      name: src.name || '',
      teams: rows.map((r, i) => ({ team: r.team, row: r, seed: i + 1, rank: rankOf.get(r.team.id), how: how.get(r.team.id) })),
    });
  }
  // the next teams out, for the playoff race
  const out = sd.rows.filter(r => !how.has(r.team.id)).map(r => ({ team: r.team, row: r, rank: r.rank, group: (scope === 0 ? divOf : confOf).get(r.team.id) }));
  const shape = bracketShape(groups.map(g => g.teams.length));
  return { format, scope: scopeName, groups, out, ...shape, rounds: roundList(format, shape, scopeName), sd };
}

// Size of the bracket: rounds inside each group, then rounds between group champions.
function bracketShape(sizes) {
  const lg = n => (n <= 1 ? 0 : Math.ceil(Math.log2(n)));
  const groupRounds = sizes.length ? Math.max(...sizes.map(lg)) : 0;
  const crossRounds = lg(sizes.length);
  return { groupRounds, crossRounds, totalRounds: groupRounds + crossRounds, size: 2 ** (groupRounds + crossRounds) };
}

function defaultRounds(shape, scopeName) {
  const { groupRounds, crossRounds, totalRounds } = shape;
  const tail = ['Final', 'Semifinals', 'Quarterfinals'];
  const label = scopeName === 'division' ? 'Division' : scopeName === 'conference' ? 'Conference' : '';
  const out = [];
  for (let i = 0; i < totalRounds; i++) {
    const inGroup = i < groupRounds && crossRounds > 0 && label;
    const fromEnd = inGroup ? groupRounds - i : totalRounds - i;
    let name = tail[fromEnd - 1] ? tail[fromEnd - 1] : `Round ${i + 1}`;
    if (inGroup) name = `${label} ${name === 'Final' ? 'Finals' : name}`;
    else if (name === 'Final') name = 'League Final';
    out.push({ name, best_of: totalRounds - i <= 2 ? 7 : 5 });
  }
  return out;
}

// The league's round names and series lengths, or the defaults when the number of rounds changed.
function roundList(format, shape, scopeName) {
  const def = defaultRounds(shape, scopeName);
  if (format.rounds.length !== def.length) return def;
  return def.map((d, i) => ({ name: format.rounds[i].name || d.name, best_of: format.rounds[i].best_of || d.best_of }));
}

// Standard bracket order: 1 v 8, 4 v 5, 2 v 7, 3 v 6 ... so the top seeds can only meet late.
function seedOrder(n) {
  let o = [1];
  while (o.length < n) { const m = o.length * 2; o = o.flatMap(x => [x, m + 1 - x]); }
  return o;
}

// First-round matchups: [{ slot, group, high, low }] (low null = bye)
function firstRound(p) {
  const per = 2 ** p.groupRounds, blocks = 2 ** p.crossRounds;
  const entrants = [];
  for (const b of seedOrder(blocks)) {
    const grp = p.groups[b - 1];
    for (const sdn of seedOrder(per)) entrants.push(grp ? (grp.teams[sdn - 1] ? { ...grp.teams[sdn - 1], group: grp.name } : null) : null);
  }
  const out = [];
  for (let i = 0; i < entrants.length / 2; i++) {
    const [a, b] = [entrants[2 * i], entrants[2 * i + 1]];
    if (!a && !b) continue;
    const [high, low] = !a || !b ? [a || b, null] : better(a, b) ? [a, b] : [b, a];
    out.push({ slot: i + 1, group: p.groupRounds > 0 ? high.group : null, high, low });
  }
  return out;
}

// Is a the higher seed? Same bracket group: lower seed number. Otherwise: better regular season.
function better(a, b) {
  if ((a.group || '') === (b.group || '') && a.seed !== b.seed) return a.seed < b.seed;
  return a.rank < b.rank;
}

function describe(f) {
  const n = f.per_group;
  if (f.qualify === 'division') return `Top ${n} in each division make the playoffs`;
  if (f.qualify === 'conference') return `Top ${n} in each conference make the playoffs`;
  if (f.qualify === 'league') return `Top ${f.total} in the league make the playoffs`;
  return `Top ${n} in each division plus ${f.wildcards} wild card${f.wildcards === 1 ? '' : 's'} make the playoffs`;
}

// Where to draw the playoff line on the standings, for a view (division | conference | league)
function cutFor(view, hasConferences, f = getFormat()) {
  if ((f.qualify === 'division' || f.qualify === 'wildcard') && view === 'division') return f.per_group;
  if (f.qualify === 'conference' && view === (hasConferences ? 'conference' : 'league')) return f.per_group;
  if (f.qualify === 'league' && view === 'league') return f.total;
  return 0;
}

// ---------------------------------------------------------------------------
// Series results
// ---------------------------------------------------------------------------
function seriesWins(sr, games) {
  const wins = { [sr.high_team_id]: 0 };
  if (sr.low_team_id) wins[sr.low_team_id] = 0;
  for (const g of games) {
    if (g.status !== 'final' || g.home_score === g.away_score) continue;
    const w = g.home_score > g.away_score ? g.home_team_id : g.away_team_id;
    if (w in wins) wins[w]++;
  }
  return wins;
}

function winnerOf(sr, games) {
  if (!sr.low_team_id) return sr.high_team_id;
  const need = Math.ceil(sr.best_of / 2);
  const w = seriesWins(sr, games);
  if (w[sr.high_team_id] >= need) return sr.high_team_id;
  if (w[sr.low_team_id] >= need) return sr.low_team_id;
  return null;
}

// Keep "if necessary" games in step with the series: once a team has won it, the games
// left are cancelled; if a result is changed and the series is open again, they come back.
function syncSeries(seriesId) {
  const sr = get('SELECT * FROM playoff_series WHERE id = ?', seriesId);
  if (!sr) return;
  const games = all('SELECT * FROM games WHERE series_id = ?', sr.id);
  if (winnerOf(sr, games)) {
    if (games.some(g => g.status === 'scheduled')) run("UPDATE games SET status = 'cancelled', auto_cancelled = 1 WHERE series_id = ? AND status = 'scheduled'", sr.id);
  } else if (games.some(g => g.auto_cancelled)) {
    run("UPDATE games SET status = 'scheduled', auto_cancelled = 0 WHERE series_id = ? AND auto_cancelled = 1", sr.id);
  }
}

function syncGame(gameId) {
  const g = get('SELECT series_id FROM games WHERE id = ?', gameId);
  if (g && g.series_id) syncSeries(g.series_id);
}

// ---------------------------------------------------------------------------
// The bracket for a season (as started), for the website and the admin
// ---------------------------------------------------------------------------
function bracket(seasonId) {
  return st.memo(`bracket:${seasonId}`, () => {
    const row = get('SELECT * FROM playoffs WHERE season_id = ?', seasonId);
    if (!row) return null;
    let format;
    try { format = JSON.parse(row.format); } catch { format = { ...normalize({}), rounds: [] }; }
    const teams = st.teamsMap().map;
    const seeds = new Map(all('SELECT * FROM playoff_teams WHERE season_id = ?', seasonId).map(t => [t.team_id, t]));
    const allGames = st.decorateGames(all("SELECT * FROM games WHERE season_id = ? AND series_id IS NOT NULL ORDER BY date, time, id", seasonId));
    const gamesBy = new Map();
    for (const g of allGames) { if (!gamesBy.has(g.series_id)) gamesBy.set(g.series_id, []); gamesBy.get(g.series_id).push(g); }
    const side = id => {
      if (!id) return null;
      const s = seeds.get(id) || {};
      return { team: teams.get(id), id, seed: s.seed || null, rank: s.rank || 99, group: s.group_name || '', how: s.how || '' };
    };
    const rounds = new Map();
    for (const sr of all('SELECT * FROM playoff_series WHERE season_id = ? ORDER BY round, slot', seasonId)) {
      const games = gamesBy.get(sr.id) || [];
      const wins = seriesWins(sr, games);
      const winner = winnerOf(sr, games);
      const high = side(sr.high_team_id), low = side(sr.low_team_id);
      if (high) high.wins = wins[sr.high_team_id] || 0;
      if (low) low.wins = wins[sr.low_team_id] || 0;
      const need = Math.ceil(sr.best_of / 2);
      for (const g of games) {
        const n = parseInt(String(g.game_number || '').replace(/\D/g, ''), 10);
        g.ifNecessary = n > need && g.status === 'scheduled';
      }
      const x = { ...sr, high, low, bye: !low, games, need, winner, done: !!winner, status: '' };
      const abbr = id => (teams.get(id) || {}).abbr || '';
      if (!low) x.status = 'Bye to the next round';
      else if (winner) x.status = `${abbr(winner)} wins ${Math.max(high.wins, low.wins)}–${Math.min(high.wins, low.wins)}`;
      else if (high.wins === low.wins) x.status = high.wins ? `Series tied ${high.wins}–${low.wins}` : `Best of ${sr.best_of}`;
      else x.status = `${abbr(high.wins > low.wins ? high.id : low.id)} leads ${Math.max(high.wins, low.wins)}–${Math.min(high.wins, low.wins)}`;
      x.next = games.find(g => g.status === 'scheduled' || g.status === 'live') || null;
      if (!rounds.has(sr.round)) rounds.set(sr.round, { round: sr.round, name: sr.round_name, best_of: sr.best_of, series: [] });
      rounds.get(sr.round).series.push(x);
    }
    const list = [...rounds.values()];
    const last = list[list.length - 1];
    const lastDone = !!last && last.series.every(s => s.done);
    const alive = last ? last.series.length : 0;
    const champion = last && lastDone && alive === 1 && !last.series[0].bye ? teams.get(last.series[0].winner) : null;
    const plannedRounds = format.totalRounds || list.length;
    const nextRound = last && lastDone && alive > 1 ? last.round + 1 : null;
    const nextInfo = nextRound ? ((format.rounds || [])[nextRound - 1] || { name: `Round ${nextRound}`, best_of: 7 }) : null;
    return {
      format, started: row.created_at, rounds: list, champion, nextRound, nextInfo, plannedRounds,
      seeds: [...seeds.values()].sort((a, b) => (a.group_name || '').localeCompare(b.group_name || '') || a.seed - b.seed).map(s => ({ ...s, team: teams.get(s.team_id) })),
    };
  }, seasonVersion(seasonId));
}

// ---------------------------------------------------------------------------
// Starting the playoffs and creating each round
// ---------------------------------------------------------------------------
function homeIsHigh(pattern, bestOf, n) {
  if (pattern === 'alt' || bestOf <= 3) return n % 2 === 1;
  const seq = (HOME[pattern] || HOME['2-2-1-1-1']).seq[bestOf] || 'HHLLHLHLH';
  return seq[n - 1] !== 'L';
}

function scheduleGames(seasonId, seriesId, roundName, bestOf, highId, lowId, o, format) {
  if (!lowId || !o.schedule) return 0;
  const teams = st.teamsMap().map;
  const gap = int(o.gap, 1, 14, 2);
  for (let n = 1; n <= bestOf; n++) {
    const hi = homeIsHigh(format.home, bestOf, n);
    const home = hi ? highId : lowId, away = hi ? lowId : highId;
    insert('games', {
      season_id: seasonId, game_type: 'playoff', series_id: seriesId, series_label: roundName, game_number: `G${n}`,
      date: addDays(o.start_date, (n - 1) * gap), time: o.time || '19:30', home_team_id: home, away_team_id: away,
      venue: (teams.get(home) || {}).arena || null, status: 'scheduled',
    });
  }
  return bestOf;
}

function checkOpts(o) {
  const out = { start_date: String(o.start_date || ''), gap: int(o.gap, 1, 14, 2), time: /^\d{2}:\d{2}$/.test(String(o.time || '')) ? String(o.time) : '19:30', schedule: o.schedule !== false && o.schedule !== '0' && o.schedule !== 0 };
  if (out.schedule && !/^\d{4}-\d{2}-\d{2}$/.test(out.start_date)) throw bad('Choose the date of game 1');
  return out;
}

// Start the playoffs from the standings. overrides: { 'groupIndex:seed': teamId } to change who is in a spot.
function start(seasonId, opts = {}) {
  if (get('SELECT 1 FROM playoffs WHERE season_id = ?', seasonId)) throw bad('The playoffs have already started for this season');
  const o = checkOpts(opts);
  const p = plan(seasonId, opts.format ? normalize(opts.format) : getFormat());
  if (p.totalRounds < 1) throw bad('At least two teams have to make the playoffs');
  const ov = opts.overrides || {};
  const teams = st.teamsMap().map;
  const rankOf = new Map(p.sd.rows.map(r => [r.team.id, r.rank]));
  const used = new Set();
  p.groups.forEach((grp, gi) => {
    grp.teams = grp.teams.map(t => {
      const pick = Number(ov[`${gi}:${t.seed}`]) || t.team.id;
      if (!teams.get(pick)) throw bad('Unknown team');
      if (used.has(pick)) throw bad(`${teams.get(pick).city} ${teams.get(pick).name} is in the bracket twice`);
      used.add(pick);
      return pick === t.team.id ? t : { ...t, team: teams.get(pick), rank: rankOf.get(pick) || 99, how: 'Chosen by the league' };
    });
  });
  const rounds = p.rounds.map((r, i) => ({ name: String((opts.rounds && opts.rounds[i] && opts.rounds[i].name) || r.name).trim().slice(0, 40) || r.name, best_of: BEST_OF.includes(Number(opts.rounds && opts.rounds[i] && opts.rounds[i].best_of)) ? Number(opts.rounds[i].best_of) : r.best_of }));
  const snapshot = { ...p.format, rounds, scope: p.scope, groupRounds: p.groupRounds, crossRounds: p.crossRounds, totalRounds: p.totalRounds, size: p.size };
  return tx(() => {
    insert('playoffs', { season_id: seasonId, format: JSON.stringify(snapshot) });
    for (const grp of p.groups) for (const t of grp.teams) insert('playoff_teams', { season_id: seasonId, team_id: t.team.id, seed: t.seed, group_name: grp.name || null, rank: t.rank, how: t.how });
    let games = 0;
    for (const m of firstRound(p)) {
      const id = insert('playoff_series', {
        season_id: seasonId, round: 1, slot: m.slot, round_name: rounds[0].name, group_name: m.group || null, best_of: rounds[0].best_of,
        high_team_id: m.high.team.id, low_team_id: m.low ? m.low.team.id : null,
      });
      games += scheduleGames(seasonId, id, rounds[0].name, rounds[0].best_of, m.high.team.id, m.low && m.low.team.id, o, snapshot);
    }
    return { games };
  });
}

// Create the next round from the winners of the last one.
function nextRound(seasonId, opts = {}) {
  const b = bracket(seasonId);
  if (!b) throw bad('The playoffs have not started');
  if (!b.nextRound) throw bad(b.champion ? 'The playoffs are over' : 'Every series in the current round has to be decided first');
  const o = checkOpts(opts);
  const f = b.format;
  const r = b.nextRound;
  const info = b.nextInfo;
  const name = String(opts.name || info.name || `Round ${r}`).trim().slice(0, 40);
  const bestOf = BEST_OF.includes(Number(opts.best_of)) ? Number(opts.best_of) : info.best_of || 7;
  const prev = b.rounds[b.rounds.length - 1].series;
  const seedOf = new Map(b.seeds.map(s => [s.team_id, s]));
  const ent = id => { const s = seedOf.get(id) || {}; return { id, seed: s.seed || 99, rank: s.rank || 99, group: s.group_name || '' }; };
  const pairs = [];
  if (f.reseed) {
    const alive = prev.map(s => ent(s.winner));
    const byGroup = new Map();
    for (const a of alive) { if (!byGroup.has(a.group)) byGroup.set(a.group, []); byGroup.get(a.group).push(a); }
    const inGroups = [...byGroup.values()].some(l => l.length > 1);
    const pools = inGroups ? [...byGroup.values()] : [alive];
    for (const pool of pools) {
      pool.sort((x, y) => (inGroups ? x.seed - y.seed : 0) || x.rank - y.rank);
      if (pool.length % 2) pairs.push([pool.shift(), null]);   // odd number left: the best seed has a bye
      while (pool.length) pairs.push([pool.shift(), pool.pop()]);
    }
  } else {
    const bySlot = new Map(prev.map(s => [s.slot, ent(s.winner)]));
    const slots = Math.max(...prev.map(s => s.slot));
    for (let k = 1; k <= Math.ceil(slots / 2); k++) {
      const a = bySlot.get(2 * k - 1) || null, c = bySlot.get(2 * k) || null;
      if (!a && !c) continue;
      if (!a || !c) pairs.push([a || c, null]);
      else pairs.push(better(a, c) ? [a, c] : [c, a]);
    }
  }
  return tx(() => {
    let games = 0;
    pairs.forEach(([high, low], i) => {
      const group = high.group && (!low || low.group === high.group) ? high.group : null;
      const id = insert('playoff_series', { season_id: seasonId, round: r, slot: i + 1, round_name: name, group_name: group, best_of: bestOf, high_team_id: high.id, low_team_id: low ? low.id : null });
      games += scheduleGames(seasonId, id, name, bestOf, high.id, low && low.id, o, f);
    });
    return { games, series: pairs.length };
  });
}

// Remove the last round (only while none of its games has been played).
function undoRound(seasonId) {
  const last = get('SELECT MAX(round) AS r FROM playoff_series WHERE season_id = ?', seasonId).r;
  if (!last) {
    if (get('SELECT 1 FROM playoffs WHERE season_id = ?', seasonId)) {
      tx(() => { run('DELETE FROM playoff_teams WHERE season_id = ?', seasonId); run('DELETE FROM playoffs WHERE season_id = ?', seasonId); });
      return { round: 0 };
    }
    throw bad('The playoffs have not started');
  }
  const played = get(`SELECT COUNT(*) AS n FROM games WHERE series_id IN (SELECT id FROM playoff_series WHERE season_id = ? AND round = ?) AND status IN ('final', 'live')`, seasonId, last).n;
  if (played) throw bad('Games in this round have already been played. Change or delete those games first.');
  tx(() => {
    run('DELETE FROM games WHERE series_id IN (SELECT id FROM playoff_series WHERE season_id = ? AND round = ?)', seasonId, last);
    run('DELETE FROM playoff_series WHERE season_id = ? AND round = ?', seasonId, last);
    if (last === 1) { run('DELETE FROM playoff_teams WHERE season_id = ?', seasonId); run('DELETE FROM playoffs WHERE season_id = ?', seasonId); }
  });
  return { round: last };
}

// Default first game date: two days after the last regular-season game.
function suggestedStart(seasonId, tz) {
  const r = get("SELECT MAX(date) AS d FROM games WHERE season_id = ? AND game_type = 'regular'", seasonId);
  const today = todayISO(tz || getSettings().timezone);
  const d = r && r.d ? addDays(r.d, 2) : today;
  return d < today ? today : d;
}

// The champion of playoff games entered by hand (no bracket): the winner of a lone last series.
function handChampion(rounds) {
  const last = rounds[rounds.length - 1];
  if (!last || last.series.length !== 1) return null;
  const sr = last.series[0];
  const need = sr.label.match(/final/i) ? 4 : 3;
  return [sr.teamA, sr.teamB].find(t => sr.wins[t.id] >= need) || null;
}
// The season's champion (a team), or null while the playoffs are on or without any
function champion(seasonId) {
  const b = bracket(seasonId);
  if (b) return b.champion || null;
  const rounds = st.playoffSeries(seasonId);
  return rounds.length ? handChampion(rounds) : null;
}

module.exports = {
  QUALIFY, SCOPES, HOME, BEST_OF, DEFAULT_FORMAT, normalize, getFormat, saveFormat, plan, firstRound, seedOrder, defaultRounds,
  describe, cutFor, bracket, start, nextRound, undoRound, syncGame, syncSeries, winnerOf, homeIsHigh, suggestedStart, ordinal,
  handChampion, champion,
};
