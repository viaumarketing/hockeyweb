'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get, all, run } = require('../src/db');
const seed = require('../src/seed');
const games = require('../src/lib/games');
const susp = require('../src/lib/suspensions');
const trades = require('../src/lib/trades');
const fmt = require('../src/lib/format');
const { currentSeason, getSettings } = require('../src/lib/settings');

seed.seedBlank({ adminPassword: 'test-password' });
const season = currentSeason();
const div = get('SELECT id FROM divisions LIMIT 1').id;
const admin = { id: get("SELECT id FROM users WHERE role = 'admin'").id, role: 'admin' };
const today = fmt.todayISO(getSettings().timezone);
const day = n => fmt.addDays(today, n);

function team(city, abbr) {
  const id = insert('teams', { slug: abbr.toLowerCase(), city, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1 });
  const ids = {};
  for (const [k, pos, n] of [['c', 'C', 9], ['w', 'LW', 10], ['d', 'D', 4], ['r', 'RW', 11], ['g', 'G', 30], ['g2', 'G', 31]]) {
    ids[k] = insert('players', { first_name: abbr, last_name: k, position: pos });
    insert('roster', { season_id: season.id, team_id: id, player_id: ids[k], number: String(n), status: 'active' });
  }
  ids.coach = insert('staff', { team_id: id, name: `${abbr} Coach`, role: 'Head Coach' });
  return { id, ...ids, user: { id: insert('users', { email: `${abbr}@x.test`, name: abbr, password_hash: 'x', role: 'team', team_id: id }), role: 'team', team_id: id } };
}
const A = team('Alpha', 'AAA');
const B = team('Bravo', 'BBB');
const C = team('Charlie', 'CCC');
const game = (date, home, away, extra = {}) => insert('games', { season_id: season.id, date, time: '19:00', home_team_id: home.id, away_team_id: away.id, game_type: 'regular', status: 'final', ...extra });

const G0 = game(day(-10), A, B);                                    // incident
const G1 = game(day(-8), B, A);
const G2 = game(day(-6), A, C, { status: 'postponed' });             // does not count
const G3 = game(day(-5), C, A, { game_type: 'exhibition' });          // does not count
const G4 = game(day(-3), A, C);
const G5 = game(day(2), A, B, { status: 'scheduled' });
const G6 = game(day(5), C, A, { status: 'scheduled' });
const C1 = game(day(1), C, B, { status: 'scheduled' });
const C2 = game(day(4), B, C, { status: 'scheduled' });

const err = (fn, re) => assert.throws(fn, e => (re ? re.test(e.message) : true) && !!e.status);
const ids = list => list.map(g => g.id);

// ---------------------------------------------------------------------------
test('a games suspension counts the team’s next league games after the incident', () => {
  const id = susp.create({ team_id: A.id, person: `player:${A.c}`, infraction: 'Checking to the head', kind: 'games', games: 3, game_id: G0 }, admin);
  let s = susp.getSuspension(id);
  assert.equal(s.start_date, day(-10), 'starts on the incident date');
  assert.deepEqual(ids(s.covered), [G1, G4, G5], 'skips the incident, postponed and exhibition games');
  assert.equal(s.served, 2);
  assert.equal(s.remaining, 1);
  assert.equal(s.state, 'active');
  assert.equal(s.progressText, '2 of 3 served · 1 to go');
  assert.equal(susp.gameNote(susp.forGame(G5)[0]), 'Game 3 of 3');
  assert.equal(susp.forGame(G6).length, 0, 'the game after the suspension is clear');
  assert.equal(susp.currentByPlayer().get(A.c).id, id);

  // default lineup leaves him out
  games.startGame(G5);
  const lu = all('SELECT player_id FROM game_lineups WHERE game_id = ? AND team_id = ?', G5, A.id).map(r => r.player_id);
  assert.ok(!lu.includes(A.c), 'suspended player is not dressed');
  assert.ok(lu.includes(A.w));
  games.finalize(G5, 'REG');
  s = susp.getSuspension(id);
  assert.equal(s.state, 'served');
  assert.equal(susp.currentByPlayer().get(A.c), undefined);
  assert.equal(susp.forGame(G5)[0].served, true, 'the game sheet still shows he sat out');
});

test('games already served elsewhere reduce what is left', () => {
  const id = susp.create({ team_id: B.id, person: `player:${B.d}`, infraction: 'Fighting', kind: 'games', games: 2, served_adjust: 1, start_date: day(-1) }, admin);
  const s = susp.getSuspension(id);
  assert.deepEqual(ids(s.covered), [C1]);
  assert.equal(susp.gameNote(susp.forGame(C1).find(x => x.s.id === id)), 'Game 2 of 2');
});

test('staff suspensions through a date show on the team’s game sheets', () => {
  const id = susp.create({ team_id: A.id, person: `staff:${A.coach}`, infraction: 'Abuse of officials', kind: 'date', start_date: day(-4), end_date: day(3) }, admin);
  const s = susp.getSuspension(id);
  assert.equal(s.person_name, 'AAA Coach');
  assert.equal(s.person_role, 'Head Coach');
  assert.deepEqual(ids(s.covered), [G4, G5]);
  assert.ok(susp.forGame(G5).some(x => x.s.id === id && x.s.isStaff));
  assert.equal(susp.currentByStaff().get(A.coach).id, id);
  err(() => susp.create({ team_id: B.id, person: `staff:${A.coach}`, infraction: 'x', kind: 'games', games: 1 }, admin), /not with this team/);
  err(() => susp.create({ team_id: A.id, person: `staff:${A.coach}`, infraction: 'x', kind: 'date', start_date: day(2), end_date: day(1) }, admin), /before the start/);
});

test('indefinite suspensions run until lifted; rescinded ones disappear', () => {
  const id = susp.create({ team_id: B.id, person: `player:${B.w}`, infraction: 'Under league review', kind: 'indefinite', start_date: day(-9) }, admin);
  assert.deepEqual(ids(susp.getSuspension(id).covered), [G1, C1, G5, C2]);
  susp.lift(id, 'Reinstated after review');
  let s = susp.getSuspension(id);
  assert.equal(s.state, 'lifted');
  assert.deepEqual(ids(s.covered), [G1], 'future games no longer covered');
  err(() => susp.lift(id), /already lifted/);
  susp.reinstate(id);
  assert.equal(susp.getSuspension(id).state, 'active');

  const r = susp.create({ team_id: B.id, person: 'other', person_name: 'Assistant Trainer', person_role: 'Trainer', infraction: 'Leaving the bench', kind: 'games', games: 1, start_date: day(-1), public: '1' }, admin);
  assert.ok(susp.forGame(C1).some(x => x.s.id === r));
  susp.rescind(r, 'Overturned on appeal');
  s = susp.getSuspension(r);
  assert.equal(s.state, 'rescinded');
  assert.ok(!susp.forGame(C1).some(x => x.s.id === r));
  assert.ok(!susp.list({ publicOnly: true }).some(x => x.id === r), 'rescinded suspensions are not published');
});

test('private suspensions are enforced but not published', () => {
  const id = susp.create({ team_id: C.id, person: `player:${C.r}`, infraction: 'Team discipline', kind: 'games', games: 1, start_date: today, public: ['0'] }, admin);
  assert.ok(susp.suspendedPlayerIds(C1).has(C.r));
  assert.ok(!susp.forGame(C1, { publicOnly: true }).some(x => x.s.id === id));
  assert.ok(susp.forGame(C1).some(x => x.s.id === id));
  susp.remove(id);
});

test('a traded player serves the rest of his suspension with his new team', () => {
  const id = susp.create({ team_id: A.id, person: `player:${A.r}`, infraction: 'Spearing', kind: 'games', games: 3, start_date: day(-4) }, admin);
  assert.deepEqual(ids(susp.getSuspension(id).covered), [G4, G5, G6]);
  const t = trades.propose({ team_ids: [A.id, C.id], items: [
    { kind: 'player', from_team_id: A.id, to_team_id: C.id, player_id: A.r },
    { kind: 'other', from_team_id: C.id, to_team_id: A.id, description: 'Future considerations' },
  ] }, admin);
  trades.respond(t, A.id, true, admin);
  trades.respond(t, C.id, true, admin);
  trades.decide(t, true, '', admin);
  const s = susp.getSuspension(id);
  assert.equal(s.currentTeam.id, C.id);
  assert.equal(s.team.id, A.id, 'the record keeps the team he was suspended with');
  assert.deepEqual(ids(s.covered), [G4, C1, C2], 'served game with the old team, then the new team’s games');
  assert.ok(susp.forGame(C1).some(x => x.s.id === id && x.team_id === C.id));
  assert.ok(!susp.forGame(G5).some(x => x.s.id === id));
});

test('serious penalties wait for league review until suspended or cleared', () => {
  const g = game(day(-2), B, C);
  const major = insert('game_events', { game_id: g, type: 'penalty', team_id: B.id, period: 2, elapsed: 300, player_id: B.c, pim: 20, infraction: 'Match penalty' });
  const gm = insert('game_events', { game_id: g, type: 'penalty', team_id: C.id, period: 3, elapsed: 100, player_id: C.c, pim: 10, infraction: 'Game Misconduct' });
  const bench = insert('game_events', { game_id: g, type: 'penalty', team_id: C.id, period: 3, elapsed: 120, player_id: null, pim: 20, infraction: 'Abuse of officials' });
  insert('game_events', { game_id: g, type: 'penalty', team_id: C.id, period: 1, elapsed: 100, player_id: C.w, pim: 2, infraction: 'Tripping' });
  assert.deepEqual(susp.reviewQueue().map(e => e.id).sort(), [major, gm, bench].sort());
  susp.create({ team_id: B.id, person: `player:${B.c}`, infraction: 'Match penalty', kind: 'games', games: 5, game_id: g, event_id: major }, admin);
  susp.dismissReview(gm, admin, 'No further action');
  susp.create({ team_id: C.id, person: `staff:${C.coach}`, infraction: 'Abuse of officials', kind: 'games', games: 1, game_id: g, event_id: bench }, admin);
  assert.deepEqual(susp.reviewQueue(), []);
  const marks = susp.byEvent(g);
  assert.ok(marks.get(major) && marks.get(bench));
  err(() => susp.create({ team_id: A.id, person: `player:${A.c}`, infraction: 'x', kind: 'games', games: 1, game_id: g }, admin), /must involve this team/);
});

test('a suspended goalie is never the default starter', () => {
  const g = game(day(6), B, A, { status: 'scheduled' });
  insert('game_events', { game_id: G1, type: 'goalie', team_id: B.id, period: 1, elapsed: 0, player_id: B.g });
  susp.create({ team_id: B.id, person: `player:${B.g}`, infraction: 'Leaving the crease to fight', kind: 'date', start_date: day(6), end_date: day(6) }, admin);
  games.startGame(g);
  const starter = get("SELECT player_id FROM game_events WHERE game_id = ? AND team_id = ? AND type = 'goalie'", g, B.id);
  assert.equal(starter.player_id, B.g2);
  run('DELETE FROM games WHERE id = ?', g);
});
