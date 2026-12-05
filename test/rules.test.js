'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get, all, run } = require('../src/db');
const seed = require('../src/seed');
const games = require('../src/lib/games');
const st = require('../src/lib/stats');
const pen = require('../src/lib/penalties');
const po = require('../src/lib/playoffs');
const susp = require('../src/lib/suspensions');
const fmt = require('../src/lib/format');
const { currentSeason, setSettings, getSettings } = require('../src/lib/settings');

seed.seedBlank({ adminPassword: 'test-password' });
const season = currentSeason();
const today = fmt.todayISO(getSettings().timezone);
const day = n => fmt.addDays(today, n);
const divA = get('SELECT id FROM divisions ORDER BY id LIMIT 1').id;
const divB = insert('divisions', { name: 'East Division', sort_order: 2 });

let n = 0;
function team(abbr, div = divA) {
  const id = insert('teams', { slug: abbr.toLowerCase(), city: abbr, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1 });
  const p = insert('players', { first_name: abbr, last_name: 'Skater', position: 'C' });
  insert('roster', { season_id: season.id, team_id: id, player_id: p, number: '9', status: 'active' });
  return { id, p, abbr };
}
// a final game: home goals, away goals, REG | OT | SO
function result(home, away, hs, as, type = 'REG', extra = {}) {
  return insert('games', { season_id: season.id, date: day(-30 + n++ % 25), time: '19:00', home_team_id: home.id, away_team_id: away.id, game_type: 'regular', status: 'final', home_score: hs, away_score: as, final_type: type, ...extra });
}
const order = rows => rows.map(r => r.team.abbr);
const err = (fn, re) => assert.throws(fn, e => (re ? re.test(e.message) : true) && !!e.status);

// ---------------------------------------------------------------------------
// Penalty types
// ---------------------------------------------------------------------------
test('penalty types: defaults, lengths from the infraction, power plays and review', () => {
  assert.ok(pen.classes().length >= 5, 'default lengths are created');
  assert.ok(pen.typeByName('fighting'), 'default infractions are created');
  const A = team('PA'), B = team('PB');
  const g = insert('games', { season_id: season.id, date: day(-1), time: '19:00', home_team_id: A.id, away_team_id: B.id, status: 'live' });
  const major = pen.classes().find(c => c.name === 'Major');
  const misc = pen.classes().find(c => c.name === 'Misconduct');
  // "fighting" (any case) is stored with the list's spelling and gets its usual length
  const e1 = games.addEvent(g, { type: 'penalty', team_id: A.id, period: 1, elapsed: 60, player_id: A.p, infraction: 'fighting' });
  let ev = get('SELECT * FROM game_events WHERE id = ?', e1);
  assert.equal(ev.infraction, 'Fighting');
  assert.equal(ev.penalty_class_id, major.id);
  assert.equal(ev.pim, 5);
  // the scorekeeper's choice of length wins
  const e2 = games.addEvent(g, { type: 'penalty', team_id: B.id, period: 1, elapsed: 120, player_id: B.p, infraction: 'Roughing', penalty_class_id: misc.id });
  ev = get('SELECT * FROM game_events WHERE id = ?', e2);
  assert.equal(ev.pim, 10);
  assert.equal(pen.lengthNote(ev), 'Misconduct', 'an unusual length is shown');
  assert.equal(pen.lengthNote(get('SELECT * FROM game_events WHERE id = ?', e1)), '', 'the usual length is not');
  // power plays follow the length: the major counts, the misconduct does not
  run("UPDATE games SET status = 'final', final_type = 'REG' WHERE id = ?", g);
  const an = st.analyzeGame(get('SELECT * FROM games WHERE id = ?', g), all('SELECT * FROM game_events WHERE game_id = ?', g), [], getSettings());
  assert.equal(an.ppOpp[B.id], 1, 'B gets a power play for the fighting major');
  assert.equal(an.ppOpp[A.id], 0, 'a misconduct gives no power play');
  // turning power play off for majors removes it
  pen.saveClasses([{ ...major, power_play: '0', review: '0', active: '1' }]);
  const an2 = st.analyzeGame(get('SELECT * FROM games WHERE id = ?', g), all('SELECT * FROM game_events WHERE game_id = ?', g), [], getSettings());
  assert.equal(an2.ppOpp[B.id], 0);
  pen.saveClasses([{ ...major, power_play: '1', review: '0', active: '1' }]);
  // review: an infraction marked for review lands in the suspension review list
  const rough = pen.typeByName('Roughing');
  setSettings({ review_pim: '0' });
  assert.equal(susp.reviewQueue({}).filter(x => x.id === e2).length, 0);
  pen.saveTypes([{ id: rough.id, name: 'Roughing', class_id: rough.class_id, review: '1', active: '1' }]);
  assert.equal(susp.reviewQueue({}).filter(x => x.id === e2).length, 1);
  setSettings({ review_pim: '20' });
  // renaming an infraction renames it in past games
  pen.saveTypes([{ id: rough.id, name: 'Rough Play', class_id: rough.class_id, review: '0', active: '1' }]);
  assert.equal(get('SELECT infraction FROM game_events WHERE id = ?', e2).infraction, 'Rough Play');
  // a length that was used can't be deleted; an unused one can
  err(() => pen.deleteClass(misc.id), /turn it off/i);
  pen.saveClasses([{ name: 'Gross misconduct', minutes: '10', power_play: '0', review: '1' }]);
  const gross = pen.classes().find(c => c.name === 'Gross misconduct');
  assert.ok(gross && gross.active === 0, 'new rows are saved as given (the admin form adds active=1)');
  pen.deleteClass(gross.id);
  err(() => pen.saveTypes([{ name: 'Fighting', class_id: major.id }]), /already exists/);
  // old penalties without a length are matched on their minutes
  assert.equal(pen.classFor({ pim: 4 }).name, 'Double minor');
  run('DELETE FROM games WHERE id = ?', g);
});

// ---------------------------------------------------------------------------
// Tiebreakers
// ---------------------------------------------------------------------------
test('tiebreakers: ranked in the league’s order, head-to-head among the tied teams only', () => {
  run("DELETE FROM roster WHERE team_id IN (SELECT id FROM teams WHERE abbr IN ('PA', 'PB'))");
  run("UPDATE teams SET active = 0 WHERE abbr IN ('PA', 'PB')");
  const X = team('XXX'), Y = team('YYY'), Z = team('ZZZ');
  // X and Y both end on 4 points. Y has more regulation wins, X won the game between them.
  result(X, Y, 3, 2, 'OT');      // X 2 pts (OT win), Y 1 pt
  result(Y, Z, 4, 1);            // Y 2 pts (RW)
  result(Z, X, 2, 1, 'SO');      // Z 2, X 1 (SOL)
  result(X, Z, 1, 0, 'SO');      // X 2 (SO win), Z 1
  result(Z, Y, 2, 3, 'SO');      // Y 2, Z 1
  let sd = st.standings(season.id);
  const pts = Object.fromEntries(sd.rows.map(r => [r.team.abbr, r.pts]));
  assert.deepEqual(pts, { XXX: 5, YYY: 5, ZZZ: 4 });
  // default order: points, fewest GP, regulation wins → Y (1 RW) ahead of X (0 RW)
  assert.deepEqual(order(sd.rows), ['YYY', 'XXX', 'ZZZ']);
  // head-to-head first after points → X beat Y
  setSettings({ tiebreakers: 'pts,h2h,rw' });
  sd = st.standings(season.id);
  assert.deepEqual(order(sd.rows), ['XXX', 'YYY', 'ZZZ']);
  assert.deepEqual(sd.tiebreakers.map(t => t.key), ['pts', 'h2h', 'rw']);
  // fewest penalty minutes
  insert('game_events', { game_id: all('SELECT id FROM games WHERE home_team_id = ? LIMIT 1', X.id)[0].id, type: 'penalty', team_id: X.id, period: 1, elapsed: 10, pim: 2, infraction: 'Tripping' });
  setSettings({ tiebreakers: 'pts,pim' });
  assert.deepEqual(order(st.standings(season.id).rows), ['YYY', 'XXX', 'ZZZ']);
  // points: an OT loss worth nothing changes the totals
  setSettings({ points_otl: '0', points_sol: '0', tiebreakers: 'pts,diff' });
  sd = st.standings(season.id);
  assert.equal(sd.rows.find(r => r.team.abbr === 'YYY').pts, 4);
  assert.equal(getSettings().points_otl, 0, '0 points is kept, not replaced by the default');
  setSettings({ points_otl: '1', points_sol: '1', tiebreakers: '' });
  assert.deepEqual(st.tiebreakerKeys(), st.DEFAULT_TIEBREAKERS, 'empty falls back to the default order');
  run("DELETE FROM games WHERE season_id = ?", season.id);
  run("DELETE FROM game_events");
});

// ---------------------------------------------------------------------------
// Playoffs
// ---------------------------------------------------------------------------
test('playoffs: league format with byes, series games, auto-cancel, next rounds and champion', () => {
  run("DELETE FROM roster"); run("DELETE FROM teams");
  const T = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'].map((a, i) => team(a, i < 4 ? divA : divB));
  // T1 best ... T7 worst: each team beats every team below it
  for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) result(T[i], T[j], 3, 1);
  assert.deepEqual(order(st.standings(season.id).rows), ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);

  po.saveFormat({ qualify: 'league', total: 6, bracket: 'league', reseed: false, home: '2-2-1-1-1', rounds: [] });
  const p = po.plan(season.id);
  assert.equal(p.totalRounds, 3);
  assert.deepEqual(p.rounds.map(r => r.name), ['Quarterfinals', 'Semifinals', 'League Final']);
  const first = po.firstRound(p).map(m => `${m.high.team.abbr}-${m.low ? m.low.team.abbr : 'bye'}`);
  assert.deepEqual(first, ['T1-bye', 'T4-T5', 'T2-bye', 'T3-T6'], 'the top two seeds get byes');
  assert.equal(po.cutFor('league', false), 6);
  assert.equal(po.cutFor('division', false), 0);

  err(() => po.nextRound(season.id), /not started/);
  const r = po.start(season.id, { start_date: day(1), gap: 2, time: '19:00', schedule: true, rounds: [{ name: 'Round One', best_of: 3 }] });
  assert.equal(r.games, 6, 'two best-of-3 series, every game scheduled');
  err(() => po.start(season.id, { start_date: day(1) }), /already started/);
  let b = po.bracket(season.id);
  assert.equal(b.rounds[0].name, 'Round One');
  const s45 = b.rounds[0].series.find(s => s.high && s.high.team.abbr === 'T4');
  assert.deepEqual(s45.games.map(g => [g.game_number, g.home.abbr]), [['G1', 'T4'], ['G2', 'T5'], ['G3', 'T4']], 'best of 3: high, low, high');
  assert.equal(s45.games[2].date, day(5));
  err(() => po.nextRound(season.id, { start_date: day(9) }), /decided first/);

  // T5 wins games 1 and 2: the series is over and game 3 is cancelled automatically
  const [g1, g2, g3] = s45.games;
  games.quickResult(g1.id, { home_score: 1, away_score: 2, final_type: 'REG' });
  games.quickResult(g2.id, { home_score: 3, away_score: 0, final_type: 'REG' });
  assert.equal(get('SELECT status, auto_cancelled FROM games WHERE id = ?', g3.id).auto_cancelled, 1);
  b = po.bracket(season.id);
  assert.equal(b.rounds[0].series.find(s => s.id === s45.id).status, 'T5 wins 2–0');
  // a changed result reopens the series and brings game 3 back
  games.quickResult(g2.id, { home_score: 0, away_score: 3, final_type: 'REG' });
  assert.equal(get('SELECT status FROM games WHERE id = ?', g3.id).status, 'scheduled');
  assert.equal(st.scheduleFor(season.id, { gameType: 'playoff' }).length, 6);
  games.quickResult(g2.id, { home_score: 3, away_score: 0, final_type: 'REG' });
  assert.equal(st.scheduleFor(season.id, { gameType: 'playoff' }).length, 5, 'unneeded games are hidden from the schedule');

  // T3 beats T6
  const s36 = po.bracket(season.id).rounds[0].series.find(s => s.high && s.high.team.abbr === 'T3');
  for (const g of s36.games.slice(0, 2)) games.quickResult(g.id, g.home_team_id === s36.high.id ? { home_score: 2, away_score: 1 } : { home_score: 1, away_score: 2 });

  // fixed bracket: T1 meets the 4/5 winner (T5), T2 meets the 3/6 winner (T3)
  b = po.bracket(season.id);
  assert.equal(b.nextRound, 2);
  po.nextRound(season.id, { start_date: day(10), gap: 1, schedule: true, best_of: 1 });
  b = po.bracket(season.id);
  assert.deepEqual(b.rounds[1].series.map(s => `${s.high.team.abbr}-${s.low.team.abbr}`), ['T1-T5', 'T2-T3']);
  assert.equal(b.rounds[1].best_of, 1);

  // undo the round (nothing played yet), then re-seed instead: T1 still plays the lowest seed left (T5)
  po.undoRound(season.id);
  assert.equal(po.bracket(season.id).rounds.length, 1);
  run("UPDATE playoffs SET format = json_set(format, '$.reseed', json('true')) WHERE season_id = ?", season.id);
  po.nextRound(season.id, { start_date: day(10), gap: 1, schedule: true, best_of: 1 });
  b = po.bracket(season.id);
  assert.deepEqual(b.rounds[1].series.map(s => `${s.high.team.abbr}-${s.low.team.abbr}`), ['T1-T5', 'T2-T3']);
  for (const s of b.rounds[1].series) games.quickResult(s.games[0].id, s.games[0].home_team_id === s.high.id ? { home_score: 4, away_score: 1 } : { home_score: 1, away_score: 4 });

  po.nextRound(season.id, { start_date: day(14), gap: 1, schedule: true, best_of: 1 });
  b = po.bracket(season.id);
  assert.equal(b.rounds[2].name, 'League Final');
  const fin = b.rounds[2].series[0];
  assert.equal(`${fin.high.team.abbr}-${fin.low.team.abbr}`, 'T1-T2');
  games.quickResult(fin.games[0].id, { home_score: 2, away_score: 5 });
  b = po.bracket(season.id);
  assert.equal(b.champion.abbr, 'T2');
  assert.equal(b.nextRound, null);
  err(() => po.nextRound(season.id, { start_date: day(20) }), /over/);
  err(() => po.undoRound(season.id), /already been played/);
});

test('playoffs: division brackets, wild cards and seed overrides', () => {
  run('DELETE FROM games'); run('DELETE FROM playoff_series'); run('DELETE FROM playoff_teams'); run('DELETE FROM playoffs');
  // standings stay T1..T7; division A: T1-T4, division B: T5-T7
  po.saveFormat({ qualify: 'division', per_group: 2, bracket: 'division' });
  for (let i = 0; i < 7; i++) for (let j = i + 1; j < 7; j++) {
    const ti = get('SELECT id FROM teams WHERE abbr = ?', `T${i + 1}`).id, tj = get('SELECT id FROM teams WHERE abbr = ?', `T${j + 1}`).id;
    result({ id: ti }, { id: tj }, 3, 1);
  }
  let p = po.plan(season.id);
  assert.deepEqual(p.groups.map(g => g.teams.map(t => t.team.abbr)), [['T1', 'T2'], ['T5', 'T6']]);
  assert.deepEqual(p.rounds.map(r => r.name), ['Division Finals', 'League Final']);
  assert.equal(po.cutFor('division', false), 2);

  // division leaders plus 2 wild cards, seeded league-wide with division winners first
  po.saveFormat({ qualify: 'wildcard', per_group: 1, wildcards: 2, bracket: 'league', winners_first: true });
  p = po.plan(season.id);
  assert.deepEqual(p.groups[0].teams.map(t => `${t.seed}${t.team.abbr}`), ['1T1', '2T5', '3T2', '4T3']);
  const how = p.groups[0].teams.map(t => t.how);
  assert.match(how[0], /^1st in /);
  assert.equal(how[1], '1st in East Division');
  assert.deepEqual(how.slice(2), ['Wild card 1', 'Wild card 2']);
  assert.deepEqual(po.firstRound(p).map(m => `${m.high.team.abbr}-${m.low.team.abbr}`), ['T1-T3', 'T5-T2']);

  // the league swaps a team in: T7 takes T3's spot
  const T7 = get("SELECT id FROM teams WHERE abbr = 'T7'").id;
  po.start(season.id, { schedule: false, overrides: { '0:4': T7 } });
  const b = po.bracket(season.id);
  assert.deepEqual(b.rounds[0].series.map(s => `${s.high.team.abbr}-${s.low.team.abbr}`), ['T1-T7', 'T5-T2']);
  assert.equal(b.seeds.find(s => s.team_id === T7).how, 'Chosen by the league');
  assert.equal(get('SELECT COUNT(*) AS n FROM games WHERE series_id IS NOT NULL').n, 0, 'no games when not scheduling');
  err(() => po.start(season.id, {}), /already started/);
  po.undoRound(season.id);
  err(() => po.start(season.id, { schedule: false, overrides: { '0:4': get("SELECT id FROM teams WHERE abbr = 'T1'").id } }), /twice/);
});

test('playoffs: home-ice patterns and default round names', () => {
  const seq = (pat, bo) => Array.from({ length: bo }, (_, i) => (po.homeIsHigh(pat, bo, i + 1) ? 'H' : 'L')).join('');
  assert.equal(seq('2-2-1-1-1', 7), 'HHLLHLH');
  assert.equal(seq('2-3-2', 7), 'HHLLLHH');
  assert.equal(seq('alt', 7), 'HLHLHLH');
  assert.equal(seq('2-2-1-1-1', 5), 'HHLLH');
  assert.equal(seq('2-3-2', 3), 'HLH');
  assert.deepEqual(po.seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.deepEqual(po.defaultRounds({ groupRounds: 2, crossRounds: 1, totalRounds: 3 }, 'division').map(r => `${r.name}/${r.best_of}`), ['Division Semifinals/5', 'Division Finals/7', 'League Final/7']);
  const f = po.normalize({ qualify: 'nope', per_group: 99, home: 'x', rounds: [{ name: 'A', best_of: 4 }] });
  assert.equal(f.qualify, 'division');
  assert.equal(f.per_group, 16);
  assert.equal(f.home, '2-2-1-1-1');
  assert.equal(f.rounds[0].best_of, 7, 'only odd series lengths');
});
