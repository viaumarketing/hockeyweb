'use strict';
// Season awards. The ones the stats decide (the scoring champion, the top goaltender, the league
// champion...) fill themselves in, as leaders while that part of the season is still being played;
// the league office names the winners of the others (most valuable player, rookie of the year...).
// A winner the office names for an award the stats decide takes the stats' place that season (a tie
// it settled, or a player it ruled out).

const { all, get, run, insert, update, tx } = require('../db');
const st = require('./stats');
const fmt = require('./format');
const { getSettings, setSettings } = require('./settings');
const records = require('./records');

const WINNERS = { player: 'A player', team: 'A team', person: 'A person (a coach, official or volunteer)' };
const share = `${Math.round(records.GOALIE_SHARE * 100)}%`;
// What the stats can decide: who wins (a player or a team), the usual name, and how.
const AUTO = {
  champion: { winner: 'team', name: 'League Champion', how: 'Won the playoffs' },
  first: { winner: 'team', name: 'Regular-Season Champion', how: 'First place in the regular-season standings' },
  points: { winner: 'player', name: 'Scoring Champion', how: 'Most points in the regular season (a tie goes to more goals)' },
  goals: { winner: 'player', name: 'Top Goal Scorer', how: 'Most goals in the regular season' },
  defence: { winner: 'player', name: 'Top Scorer on Defence', how: 'Most points by a defence player in the regular season (a tie goes to more goals)' },
  gaa: { winner: 'player', name: 'Top Goaltender', how: `Lowest goals-against average in the regular season, among goalies who played at least ${share} of the games` },
  svp: { winner: 'player', name: 'Best Save Percentage', how: `Highest save percentage in the regular season, among goalies who played at least ${share} of the games` },
  wins: { winner: 'player', name: 'Most Wins', how: 'Most wins by a goalie in the regular season' },
  playoff_points: { winner: 'player', name: 'Playoff Scoring Leader', how: 'Most points in the playoffs (a tie goes to more goals)' },
};
// A league starts with these (the office changes them as it likes).
const STARTERS = [
  { auto: 'champion' }, { auto: 'first' },
  { name: 'Most Valuable Player', description: 'The player most valuable to their team, chosen by the league.' },
  { auto: 'points' }, { auto: 'goals' }, { auto: 'gaa' },
  { name: 'Top Defence Player', description: 'The best defence player in the league.' },
  { name: 'Rookie of the Year', description: 'The best player in their first season in the league.' },
  { name: 'Playoff MVP', description: 'The most valuable player in the playoffs.' },
  { name: 'Sportsmanship Award', description: 'Skill and sportsmanship, on and off the ice.' },
  { name: 'Coach of the Year', winner: 'person', description: 'The coach chosen by the league.' },
];

const bad = msg => { const e = new Error(msg); e.status = 400; return e; };
const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

// The starter awards, once: a league that deletes some doesn't get them back.
function ensure() {
  if (getSettings().awards_ready === '1') return;
  tx(() => {
    if (!get('SELECT 1 AS x FROM award_types LIMIT 1')) {
      STARTERS.forEach((x, i) => insert('award_types', {
        name: x.name || AUTO[x.auto].name, description: x.description || null, auto: x.auto || null,
        winner: x.auto ? AUTO[x.auto].winner : x.winner || 'player', sort_order: (i + 1) * 10, active: 1, created_at: Date.now(),
      }));
    }
    setSettings({ awards_ready: '1' });
  });
}

// The award list, in the league's order; retired ones too when asked.
function types({ retired = false } = {}) {
  ensure();
  return all(`SELECT * FROM award_types${retired ? '' : ' WHERE active = 1'} ORDER BY sort_order, id`)
    .map(t => ({ ...t, how: t.auto && AUTO[t.auto] ? AUTO[t.auto].how : t.description || '' }));
}
const getType = id => get('SELECT * FROM award_types WHERE id = ?', Number(id)) || null;

// ---------------------------------------------------------------------------
// What the stats say
// ---------------------------------------------------------------------------
// The rows tied for the best: by f (higher is better), then by g; none when nobody has any.
function top(rows, f, g = () => 0) {
  const cmp = (a, b) => f(b) - f(a) || g(b) - g(a);
  const sorted = rows.filter(r => f(r) != null && Number.isFinite(f(r))).sort(cmp);
  return sorted.length ? sorted.filter(r => cmp(r, sorted[0]) === 0) : [];
}
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const line = r => `${plural(r.g, 'goal')}, ${plural(r.a, 'assist')}, ${plural(r.pts, 'point')}`;
const goalie = r => `${fmt.num(r.gaa)} goals-against average, ${fmt.pct(r.svp)} save percentage, ${plural(r.gp, 'game')}`;
const player = (r, note) => ({ player: r.player, team: r.team, number: r.number, note });

// The stats' pick for an award in a season: { winners, decided }. Until that part of the season is
// over (decided false) the winners are only leading.
function fromStats(key, seasonId) {
  const season = get('SELECT * FROM seasons WHERE id = ?', seasonId);
  if (!season || !AUTO[key]) return { winners: [], decided: false };
  const over = !records.underway(season, 'regular');
  if (key === 'champion') {
    const t = require('./playoffs').champion(seasonId);
    return { winners: t ? [{ team: t, note: '' }] : [], decided: !!t };
  }
  if (key === 'first') {
    const r = st.standings(seasonId).rows[0];
    if (!r || !r.gp) return { winners: [], decided: false };
    return { winners: [{ team: r.team, note: `${plural(r.pts, 'point')}, ${r.w}-${r.l}-${r.otl + r.sol}${r.t ? '-' + r.t : ''}` }], decided: over };
  }
  if (key === 'playoff_points') {
    const sk = records.seasonPlayers(seasonId, 'playoff').skaters;
    const done = !!require('./playoffs').champion(seasonId);
    return { winners: top(sk, r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r))), decided: done };
  }
  const { skaters, goalies } = records.seasonPlayers(seasonId, 'regular');
  let winners = [];
  if (key === 'points') winners = top(skaters, r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r)));
  else if (key === 'goals') winners = top(skaters, r => (r.g > 0 ? r.g : null)).map(r => player(r, `${plural(r.g, 'goal')} in ${plural(r.gp, 'game')}`));
  else if (key === 'defence') winners = top(skaters.filter(r => r.player.position === 'D'), r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r)));
  else if (key === 'wins') winners = top(goalies, r => (r.w > 0 ? r.w : null)).map(r => player(r, `${plural(r.w, 'win')} in ${plural(r.gp, 'game')}`));
  else {
    const min = records.goalieMinGames(seasonId);
    const q = goalies.filter(r => r.gp >= min);
    winners = (key === 'gaa' ? top(q, r => (r.gaa == null ? null : -Math.round(r.gaa * 100))) : top(q, r => (r.svp == null ? null : Math.round(r.svp * 1000))))
      .map(r => player(r, goalie(r)));
  }
  return { winners, decided: over && winners.length > 0 };
}

// ---------------------------------------------------------------------------
// A season's awards
// ---------------------------------------------------------------------------
// A winner the office named, ready to show
function named(a, seasonId) {
  const p = a.player_id ? st.playersMap().get(a.player_id) : null;
  const t = a.team_id ? st.teamsMap().map.get(a.team_id) || null : null;
  const ro = p && t ? st.rosterIndex(seasonId).get(`${t.id}:${p.id}`) : null;
  return { id: a.id, player: p || null, team: t, number: ro ? ro.number : '', name: a.person_name || '', note: a.note || '', named: true };
}

// Every award of a season, in the league's order: [{ type, winners, decided, from: 'office' | 'stats' }].
// A retired award shows only for a season the office named a winner in; an award the office names
// that has none yet shows only while the season is the current one (to be announced).
function forSeason(seasonId) {
  return st.memo(`awards:${seasonId}`, () => {
    const season = get('SELECT * FROM seasons WHERE id = ?', seasonId);
    if (!season) return [];
    const entered = all('SELECT * FROM awards WHERE season_id = ? ORDER BY id', seasonId);
    const out = [];
    for (const t of types({ retired: true })) {
      const mine = entered.filter(a => a.award_type_id === t.id);
      if (mine.length) { out.push({ type: t, winners: mine.map(a => named(a, seasonId)), decided: true, from: 'office' }); continue; }
      if (!t.active) continue;
      if (t.auto) { out.push({ type: t, ...fromStats(t.auto, seasonId), from: 'stats' }); continue; }
      if (season.is_current) out.push({ type: t, winners: [], decided: false, from: 'office' });
    }
    return out;
  }, records.version());
}

// Every winner there is (named, or decided by the stats), newest season first:
// [{ season, type, winner }]
function everyWinner() {
  return st.memo('awards:all', () => {
    const out = [];
    for (const s of records.seasonsInOrder().reverse()) {
      for (const a of forSeason(s.id)) if (a.decided) for (const w of a.winners) out.push({ season: s, type: a.type, winner: w });
    }
    return out;
  }, records.version());
}

// One award's winners, season by season, newest first: [{ season, winners }]
function history(typeId) {
  const by = new Map();
  for (const x of everyWinner()) {
    if (x.type.id !== Number(typeId)) continue;
    if (!by.has(x.season.id)) by.set(x.season.id, { season: x.season, winners: [] });
    by.get(x.season.id).winners.push(x.winner);
  }
  return [...by.values()];
}

// The awards a player has won, newest first: [{ season, type, note }]
function forPlayer(pid) {
  return everyWinner().filter(x => x.winner.player && x.winner.player.id === Number(pid)).map(x => ({ season: x.season, type: x.type, note: x.winner.note }));
}

// ---------------------------------------------------------------------------
// The league office
// ---------------------------------------------------------------------------
// Name a winner: f { season_id, award_type_id, player_id | team_id | person_name, note }
function name(f, userId) {
  const season = get('SELECT * FROM seasons WHERE id = ?', Number(f.season_id));
  const t = getType(f.award_type_id);
  if (!season) throw bad('Choose a season');
  if (!t) throw bad('Choose an award');
  const kind = t.auto ? AUTO[t.auto].winner : t.winner;
  const row = { season_id: season.id, award_type_id: t.id, player_id: null, team_id: null, person_name: null, note: clean(f.note, 200) || null, created_by: userId || null, created_at: Date.now() };
  if (kind === 'player') {
    const p = get('SELECT * FROM players WHERE id = ?', Number(f.player_id));
    if (!p) throw bad('Choose the player');
    if (get('SELECT 1 AS x FROM awards WHERE season_id = ? AND award_type_id = ? AND player_id = ?', season.id, t.id, p.id)) throw bad(`${p.first_name} ${p.last_name} already has this award for ${season.name}`);
    // their team that season: the one chosen, or the one they finished the season with
    const teams = all(`SELECT team_id FROM roster WHERE season_id = ? AND player_id = ? ORDER BY CASE WHEN status IN ('traded', 'released') THEN 1 ELSE 0 END, id DESC`, season.id, p.id).map(r => r.team_id);
    row.player_id = p.id;
    row.team_id = teams.includes(Number(f.team_id)) ? Number(f.team_id) : teams[0] || null;
  } else if (kind === 'team') {
    const team = get('SELECT * FROM teams WHERE id = ?', Number(f.team_id));
    if (!team) throw bad('Choose the team');
    if (get('SELECT 1 AS x FROM awards WHERE season_id = ? AND award_type_id = ? AND team_id = ?', season.id, t.id, team.id)) throw bad(`The ${team.city} ${team.name} already have this award for ${season.name}`);
    row.team_id = team.id;
  } else {
    row.person_name = clean(f.person_name, 120);
    if (!row.person_name) throw bad('Type the winner’s name');
    const team = f.team_id ? get('SELECT id FROM teams WHERE id = ?', Number(f.team_id)) : null;
    row.team_id = team ? team.id : null;
  }
  return insert('awards', row);
}

function unname(id) {
  const a = get('SELECT * FROM awards WHERE id = ?', Number(id));
  if (!a) throw bad('That winner is gone already');
  run('DELETE FROM awards WHERE id = ?', a.id);
  return a;
}

// Add or change an award: f { name, description, winner, auto, sort_order, active }
function saveType(f, id) {
  const auto = f.auto && AUTO[f.auto] ? f.auto : null;
  const row = {
    name: clean(f.name, 80) || (auto ? AUTO[auto].name : ''),
    description: clean(f.description, 300) || null,
    sort_order: Number.isFinite(Number(f.sort_order)) ? Math.round(Number(f.sort_order)) : 0,
  };
  if (!row.name) throw bad('Give the award a name');
  if (id) {
    const t = getType(id);
    if (!t) throw bad('That award is gone');
    // what decides it can't change once there are winners: they were chosen that way
    update('award_types', t.id, { ...row, active: f.active === undefined ? t.active : (f.active ? 1 : 0) });
    return t.id;
  }
  ensure();
  return insert('award_types', {
    ...row, auto, winner: auto ? AUTO[auto].winner : (WINNERS[f.winner] ? f.winner : 'player'), active: 1, created_at: Date.now(),
    sort_order: f.sort_order === undefined || f.sort_order === '' ? ((get('SELECT MAX(sort_order) AS m FROM award_types') || {}).m || 0) + 10 : row.sort_order,
  });
}

function deleteType(id) {
  const t = getType(id);
  if (!t) throw bad('That award is gone');
  run('DELETE FROM award_types WHERE id = ?', t.id);   // its winners go with it
  return t;
}

module.exports = { AUTO, WINNERS, STARTERS, ensure, types, getType, fromStats, forSeason, history, forPlayer, everyWinner, name, unname, saveType, deleteType };
