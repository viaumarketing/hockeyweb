'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get, all } = require('../src/db');
const seed = require('../src/seed');
const games = require('../src/lib/games');
const st = require('../src/lib/stats');
const lists = require('../src/lib/lists');
const trades = require('../src/lib/trades');
const draft = require('../src/lib/draft');
const { currentSeason } = require('../src/lib/settings');

seed.seedBlank({ adminPassword: 'test-password' });
const season = currentSeason();
const div = get('SELECT id FROM divisions LIMIT 1').id;
const admin = { id: get("SELECT id FROM users WHERE role = 'admin'").id, role: 'admin' };

function team(city, abbr) {
  const id = insert('teams', { slug: abbr.toLowerCase(), city, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1 });
  const ids = {};
  for (const [k, pos, n] of [['c', 'C', 9], ['w', 'LW', 10], ['d1', 'D', 4], ['d2', 'D', 5], ['r', 'RW', 11], ['g', 'G', 30]]) {
    ids[k] = insert('players', { first_name: abbr, last_name: k, position: pos });
    insert('roster', { season_id: season.id, team_id: id, player_id: ids[k], number: String(n), status: 'active' });
  }
  return { id, ...ids, user: { id: insert('users', { email: `${abbr}@x.test`, name: abbr, password_hash: 'x', role: 'team', team_id: id }), role: 'team', team_id: id } };
}
const A = team('Alpha', 'AAA');
const B = team('Bravo', 'BBB');
const C = team('Charlie', 'CCC');
const err = (fn, re) => assert.throws(fn, e => (re ? re.test(e.message) : true) && !!e.status);

// ---------------------------------------------------------------------------
test('plus/minus counts even-strength and shorthanded goals, never power-play goals', () => {
  const g = insert('games', { season_id: season.id, date: '2026-10-10', time: '19:00', home_team_id: A.id, away_team_id: B.id, game_type: 'regular', status: 'scheduled' });
  games.startGame(g);
  const fiveA = [A.c, A.w, A.r, A.d1, A.d2], fourB = [B.c, B.w, B.d1, B.d2];
  games.addEvent(g, { type: 'goal', team_id: A.id, period: 1, elapsed: 100, player_id: A.c, assist1_id: A.w, strength: 'EV', on_ice_for: fiveA, on_ice_against: [...fourB, B.r], add_shot: true });
  games.addEvent(g, { type: 'goal', team_id: A.id, period: 2, elapsed: 100, player_id: A.w, strength: 'PP', on_ice_for: fiveA, on_ice_against: fourB, add_shot: true });
  games.addEvent(g, { type: 'goal', team_id: B.id, period: 3, elapsed: 100, player_id: B.c, strength: 'SH', on_ice_for: fourB, on_ice_against: fiveA, add_shot: true });
  games.setPlayerStats(g, A.c, { toi: 1200 });
  games.setPlayerStats(g, A.c, { shots: 4 });
  games.finalize(g, 'REG');
  const row = id => st.skaterStats(season.id).find(r => r.player_id === id);
  assert.equal(row(A.c).pm, 0, 'A.c: +1 (EV) -1 (SH against)');
  assert.equal(row(A.r).pm, 0);
  assert.equal(row(B.r).pm, -1, 'B.r was only on for the EV goal against');
  assert.equal(row(B.c).pm, 0, 'B.c: -1 (EV against) +1 (shorthanded goal counts)');
  assert.equal(row(A.c).sog, 4, 'manual shots override the tally');
  assert.equal(row(A.w).sog, 1, 'goal counted as a shot');
  assert.equal(row(A.c).atoi, 1200);
  const box = st.gameDetail(g);
  assert.equal(box.hasPlusMinus, true);
});

test('on-ice players must belong to the right team', () => {
  const g = insert('games', { season_id: season.id, date: '2026-10-11', time: '19:00', home_team_id: A.id, away_team_id: B.id, game_type: 'regular', status: 'scheduled' });
  games.startGame(g);
  err(() => games.addEvent(g, { type: 'goal', team_id: A.id, period: 1, elapsed: 100, player_id: A.c, strength: 'EV', on_ice_for: [A.c, B.w] }), /not on the scoring team/);
});

// ---------------------------------------------------------------------------
test('lists: size limit, one team per player, locks and permissions', () => {
  const id = lists.createList({ name: 'Protected', kind: 'protected', max_size: 2, exclusive: 1, team_editable: 1 });
  lists.addEntry(id, A.id, { first_name: 'Kid', last_name: 'One', birthdate: '2011-01-01' }, A.user);
  err(() => lists.addEntry(id, B.id, { first_name: 'kid', last_name: 'one' }, B.user), /another team/);
  err(() => lists.addEntry(id, B.id, { first_name: 'Kid', last_name: 'Two' }, A.user), /cannot change/);
  lists.addEntry(id, A.id, { player_id: C.r }, A.user);
  err(() => lists.addEntry(id, A.id, { first_name: 'Kid', last_name: 'Three' }, A.user), /full/);
  // league override
  lists.addEntry(id, A.id, { first_name: 'Kid', last_name: 'Three' }, admin, { force: true });
  lists.updateList(id, { name: 'Protected', kind: 'protected', max_size: 5, exclusive: 1, team_editable: 1, locked: 1 });
  err(() => lists.addEntry(id, A.id, { first_name: 'Kid', last_name: 'Four' }, A.user), /locked/);
  assert.equal(lists.entries(id, A.id).length, 3);
});

test('affiliate call-up creates the player and adds him to the roster as AP', () => {
  const id = lists.createList({ name: 'Affiliates', kind: 'affiliate', exclusive: 1, team_editable: 1 });
  const eid = lists.addEntry(id, B.id, { first_name: 'Call', last_name: 'Up', position: 'C' }, B.user);
  const pid = lists.callUp(eid, season.id, '61');
  const r = get('SELECT * FROM roster WHERE player_id = ? AND team_id = ? AND season_id = ?', pid, B.id, season.id);
  assert.equal(r.status, 'AP');
  assert.equal(r.number, '61');
  assert.equal(lists.getEntry(eid).external, false);
});

// ---------------------------------------------------------------------------
let d;
test('draft: snake order, turn order, duplicates and list entries', () => {
  const plist = lists.createList({ name: 'Draft List', kind: 'protected', exclusive: 1, team_editable: 1 });
  d = draft.create({ name: 'Test Draft', rounds: 2, order_type: 'snake', list_id: plist, public: 1 });
  draft.setOrder(d, [A.id, B.id, C.id]);
  draft.generate(d);
  const picks = all('SELECT * FROM draft_picks WHERE draft_id = ? ORDER BY overall', d);
  assert.deepEqual(picks.map(k => k.team_id), [A.id, B.id, C.id, C.id, B.id, A.id]);
  draft.addProspect(d, { first_name: 'Top', last_name: 'Prospect', position: 'C', rank: 1 });
  draft.addProspect(d, { first_name: 'Second', last_name: 'Best', position: 'D', rank: 2 });
  const [p1] = draft.prospects(d);
  err(() => draft.makePick(d, { prospect_id: p1.id }, A.user), /not live/);
  draft.start(d);
  err(() => draft.makePick(d, { prospect_id: p1.id }, B.user), /not your turn/);
  draft.makePick(d, { prospect_id: p1.id, pick_id: picks[0].id }, A.user);
  err(() => draft.makePick(d, { prospect_id: p1.id }, B.user), /already drafted/);
  err(() => draft.makePick(d, { prospect_id: p1.id, pick_id: picks[0].id }, B.user), /no longer on the clock/);
  assert.equal(lists.entries(plist, A.id).length, 1, 'drafted player goes on the list');
  draft.makePick(d, { player_id: C.w }, admin); // league enters B's pick
  draft.undo(d);
  assert.equal(draft.current(d).team_id, B.id);
  draft.skip(d, admin);
  assert.equal(draft.current(d).team_id, C.id);
  const b = draft.board(d);
  assert.equal(b.onClock.team_id, C.id);
  assert.equal(b.totals.made, 2);
});

test('draft pause keeps the clock', () => {
  const x = draft.create({ name: 'Timed', rounds: 1, pick_seconds: 60 });
  draft.setOrder(x, [A.id, B.id]);
  draft.start(x);
  draft.pause(x);
  const left = draft.remaining(draft.getDraft(x));
  assert.ok(left > 55 && left <= 60);
});

// ---------------------------------------------------------------------------
test('trade: every team accepts, then the league approves; players, picks and rights move', () => {
  const rightsList = lists.createList({ name: 'Rights', kind: 'protected', exclusive: 1, team_editable: 1 });
  const rights = lists.addEntry(rightsList, A.id, { player_id: A.d2 }, admin);
  const pick = all('SELECT * FROM draft_picks WHERE draft_id = ? AND team_id = ? AND player_name IS NULL AND skipped = 0', d, C.id)[0];
  const id = trades.propose({ team_ids: [A.id, C.id], items: [
    { kind: 'player', from_team_id: A.id, to_team_id: C.id, player_id: A.d2 },
    { kind: 'pick', from_team_id: C.id, to_team_id: A.id, pick_id: pick.id },
  ] }, A.user);
  let t = trades.getTrade(id);
  assert.equal(t.status, 'pending');
  assert.equal(t.teams.find(x => x.team_id === A.id).status, 'accepted', 'proposing team accepts automatically');
  err(() => trades.decide(id, true, '', admin), /must accept/);
  err(() => trades.respond(id, C.id, true, A.user), /cannot answer/);
  t = trades.respond(id, C.id, true, C.user);
  assert.equal(t.status, 'league');
  err(() => trades.decide(id, true, '', C.user), /Only the league/);
  trades.decide(id, true, 'OK', admin);
  assert.equal(get('SELECT status FROM roster WHERE player_id = ? AND team_id = ?', A.d2, A.id).status, 'traded');
  assert.equal(get('SELECT status FROM roster WHERE player_id = ? AND team_id = ?', A.d2, C.id).status, 'active');
  assert.equal(get('SELECT team_id FROM draft_picks WHERE id = ?', pick.id).team_id, A.id);
  assert.equal(get('SELECT team_id FROM list_entries WHERE id = ?', rights).team_id, C.id, "the player's rights follow him");
  assert.equal(st.teamRoster(season.id, A.id).find(p => p.id === A.d2).status, 'traded');
});

test('trade approval is all-or-nothing when an item is no longer owned', () => {
  const id = trades.propose({ team_ids: [A.id, B.id, C.id], items: [
    { kind: 'player', from_team_id: A.id, to_team_id: B.id, player_id: A.r },
    { kind: 'player', from_team_id: B.id, to_team_id: C.id, player_id: B.r },
    { kind: 'other', from_team_id: C.id, to_team_id: A.id, description: 'Future considerations' },
  ] }, admin);
  for (const tm of [A, B, C]) trades.respond(id, tm.id, true, admin);
  // B releases the player before the league decides
  require('../src/db').run("UPDATE roster SET status = 'released' WHERE player_id = ? AND team_id = ?", B.r, B.id);
  err(() => trades.decide(id, true, '', admin), /no longer has/);
  assert.equal(get('SELECT status FROM roster WHERE player_id = ? AND team_id = ?', A.r, A.id).status, 'active', 'nothing moved');
  assert.equal(trades.getTrade(id).status, 'league');
  trades.decide(id, false, 'Player no longer available', admin);
  assert.equal(trades.getTrade(id).status, 'rejected');
});

test('a team rejecting closes the trade; only the proposer can withdraw', () => {
  const id = trades.propose({ team_ids: [A.id, B.id], items: [
    { kind: 'other', from_team_id: A.id, to_team_id: B.id, description: 'Cash' },
    { kind: 'other', from_team_id: B.id, to_team_id: A.id, description: 'More cash' },
  ] }, A.user);
  err(() => trades.cancel(id, B.user), /proposed/);
  trades.respond(id, B.id, false, B.user);
  assert.equal(trades.getTrade(id).status, 'rejected');
  err(() => trades.propose({ team_ids: [B.id, C.id], items: [{ kind: 'other', from_team_id: B.id, to_team_id: C.id, description: 'x' }] }, A.user), /must be part/);
});
