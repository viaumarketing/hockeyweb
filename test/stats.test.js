'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get } = require('../src/db');
const seed = require('../src/seed');
const games = require('../src/lib/games');
const st = require('../src/lib/stats');
const { currentSeason } = require('../src/lib/settings');

seed.seedBlank({ adminPassword: 'test-password' });
const season = currentSeason();
const div = get('SELECT id FROM divisions LIMIT 1').id;

function team(city, abbr) {
  const id = insert('teams', { slug: abbr.toLowerCase(), city, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1 });
  const ids = {};
  for (const [k, pos, n] of [['s1', 'C', 9], ['s2', 'LW', 10], ['s3', 'D', 4], ['g', 'G', 30]]) {
    ids[k] = insert('players', { first_name: abbr, last_name: k, position: pos });
    insert('roster', { season_id: season.id, team_id: id, player_id: ids[k], number: String(n), status: 'active' });
  }
  return { id, ...ids };
}
const A = team('Alpha', 'AAA');
const B = team('Bravo', 'BBB');
const C = team('Charlie', 'CCC');
const game = (home, away, date) => insert('games', { season_id: season.id, date, time: '19:00', home_team_id: home.id, away_team_id: away.id, game_type: 'regular', status: 'scheduled' });

// Game 1: A 2-1 B in regulation with a power-play goal, full scoresheet
const g1 = game(A, B, '2026-10-01');
games.startGame(g1);
games.addEvent(g1, { type: 'goal', team_id: A.id, period: 1, elapsed: 120, player_id: A.s1, assist1_id: A.s2, strength: 'EV' });
games.addEvent(g1, { type: 'penalty', team_id: B.id, period: 1, elapsed: 300, player_id: B.s3, infraction: 'Tripping', pim: 2 });
games.addEvent(g1, { type: 'goal', team_id: A.id, period: 1, elapsed: 360, player_id: A.s2, assist1_id: A.s1, assist2_id: A.s3, strength: 'PP' });
games.addEvent(g1, { type: 'goal', team_id: B.id, period: 2, elapsed: 600, player_id: B.s1, strength: 'EV' });
games.setShots(g1, A.id, 1, 18); games.setShots(g1, A.id, 2, 12);
games.setShots(g1, B.id, 1, 9); games.setShots(g1, B.id, 3, 11);
games.finalize(g1, 'REG');

// Game 2: B wins 3-2 in OT at C (score-only result)
const g2 = game(C, B, '2026-10-03');
games.quickResult(g2, { home_score: 2, away_score: 3, final_type: 'OT' });
// Game 3: C beats A in a shootout at home
const g3 = game(C, A, '2026-10-05');
games.quickResult(g3, { home_score: 3, away_score: 2, final_type: 'SO' });

test('game score is recomputed from goal events', () => {
  const g = games.getGame(g1);
  assert.equal(g.status, 'final');
  assert.equal(g.home_score, 2);
  assert.equal(g.away_score, 1);
});

test('standings award points for W / OTL / SOL and break ties on regulation wins', () => {
  const sd = st.standings(season.id);
  const by = id => sd.rows.find(r => r.team.id === id);
  assert.deepEqual([by(A.id).w, by(A.id).l, by(A.id).otl, by(A.id).sol, by(A.id).pts], [1, 0, 0, 1, 3]);
  assert.deepEqual([by(B.id).w, by(B.id).l, by(B.id).otl, by(B.id).pts], [1, 1, 0, 2]);
  assert.deepEqual([by(C.id).w, by(C.id).l, by(C.id).otl, by(C.id).pts], [1, 0, 1, 3]);
  // A and C tie on points; A has the regulation win
  assert.deepEqual(sd.rows.map(r => r.team.abbr), ['AAA', 'CCC', 'BBB']);
  assert.equal(by(A.id).rw, 1);
  assert.equal(by(C.id).rw, 0);
  assert.equal(by(A.id).gf, 4);
  assert.equal(by(A.id).ga, 4);
});

test('skater stats: goals, assists, power-play and game-winning goals', () => {
  const rows = st.skaterStats(season.id);
  const p = id => rows.find(r => r.player_id === id);
  assert.equal(p(A.s1).g, 1); assert.equal(p(A.s1).a, 1); assert.equal(p(A.s1).pts, 2);
  assert.equal(p(A.s2).g, 1); assert.equal(p(A.s2).ppg, 1);
  assert.equal(p(A.s2).gwg, 1, 'the second Alpha goal is the game winner');
  assert.equal(p(A.s3).a, 1);
  assert.equal(p(B.s3).pim, 2);
});

test('goalie stats come from the goalie timeline and shots', () => {
  const rows = st.goalieStats(season.id);
  const ga = rows.find(r => r.player_id === A.g);
  const gb = rows.find(r => r.player_id === B.g);
  assert.equal(ga.w, 1); assert.equal(ga.sa, 20); assert.equal(ga.ga, 1);
  assert.equal(gb.l, 1); assert.equal(gb.sa, 30); assert.equal(gb.ga, 2);
  assert.ok(Math.abs(gb.svp - 28 / 30) < 1e-9);
});

test('team special teams', () => {
  const rows = st.teamStats(season.id);
  const a = rows.find(r => r.team.id === A.id);
  const b = rows.find(r => r.team.id === B.id);
  assert.equal(a.ppg, 1);
  assert.equal(a.ppo, 1);
  assert.equal(b.pim, 2);
});

test('event validation rejects bad input', () => {
  assert.throws(() => games.addEvent(g1, { type: 'goal', team_id: 99999, period: 1, elapsed: 10 }), /not in this game/);
  assert.throws(() => games.addEvent(g1, { type: 'goal', team_id: A.id, period: 1, elapsed: 10, player_id: A.s1, assist1_id: A.s1 }), /assist/);
  assert.throws(() => games.addEvent(g1, { type: 'bogus', team_id: A.id }), /Unknown event/);
});

test('deleting a goal updates the score; reopening keeps events', () => {
  const g = games.getGame(g1);
  games.reopen(g.id);
  const ev = get("SELECT id FROM game_events WHERE game_id = ? AND type = 'goal' AND team_id = ? ORDER BY id DESC LIMIT 1", g.id, B.id);
  games.deleteEvent(g.id, ev.id);
  assert.equal(games.getGame(g.id).away_score, 0);
  assert.equal(games.getGame(g.id).status, 'live');
});
