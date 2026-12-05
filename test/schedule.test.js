'use strict';
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const { insert, get, all } = require('../src/db');
const seed = require('../src/seed');
const S = require('../src/lib/schedule');
const hd = require('../src/lib/homedates');
const { currentSeason } = require('../src/lib/settings');
const { generate, roundRobin } = S;
const { dayOfWeek } = require('../src/lib/format');

test('round robin pairs every team exactly once (even and odd team counts)', () => {
  for (const n of [4, 5, 12]) {
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    const rounds = roundRobin(ids);
    const seen = new Set();
    for (const r of rounds) {
      const inRound = new Set();
      for (const p of r) {
        assert.notEqual(p.home, p.away);
        assert.ok(!inRound.has(p.home) && !inRound.has(p.away), 'team plays twice in one round');
        inRound.add(p.home); inRound.add(p.away);
        seen.add([p.home, p.away].sort((a, b) => a - b).join('-'));
      }
    }
    assert.equal(seen.size, (n * (n - 1)) / 2);
  }
});

test('generated schedule is balanced and respects game days, skip dates and end date', () => {
  const teamIds = [1, 2, 3, 4, 5, 6];
  const r = generate({
    teamIds, startDate: '2026-09-04', endDate: '2027-02-28', days: [5, 0], times: { 5: '19:30', 0: '14:00' },
    meetings: 4, skip: ['2026-12-25', '2026-12-27'], seed: 42,
  });
  assert.equal(r.error, undefined);
  assert.equal(r.unscheduled, 0);
  assert.equal(r.games.length, (6 * 5 / 2) * 4);
  const perDay = new Map();
  const home = new Map(), away = new Map(), pair = new Map();
  for (const g of r.games) {
    assert.ok([5, 0].includes(dayOfWeek(g.date)), `game on wrong day ${g.date}`);
    assert.ok(!['2026-12-25', '2026-12-27'].includes(g.date));
    assert.ok(g.date >= '2026-09-04' && g.date <= '2027-02-28');
    assert.equal(g.time, dayOfWeek(g.date) === 5 ? '19:30' : '14:00');
    const day = perDay.get(g.date) || new Set();
    assert.ok(!day.has(g.home_team_id) && !day.has(g.away_team_id), 'a team plays twice on one day');
    day.add(g.home_team_id); day.add(g.away_team_id); perDay.set(g.date, day);
    home.set(g.home_team_id, (home.get(g.home_team_id) || 0) + 1);
    away.set(g.away_team_id, (away.get(g.away_team_id) || 0) + 1);
    const k = [g.home_team_id, g.away_team_id].sort().join('-');
    pair.set(k, (pair.get(k) || 0) + 1);
  }
  for (const id of teamIds) {
    assert.equal(home.get(id), 10, 'home games balanced');
    assert.equal(away.get(id), 10, 'away games balanced');
  }
  for (const n of pair.values()) assert.equal(n, 4);
});

test('generator reports games that do not fit and bad input', () => {
  const tight = generate({ teamIds: [1, 2, 3, 4], startDate: '2026-09-04', endDate: '2026-09-20', days: [5], meetings: 2, seed: 1 });
  assert.ok(tight.unscheduled > 0);
  assert.ok(tight.games.length < 12);
  assert.ok(generate({ teamIds: [1], startDate: '2026-09-04', days: [5] }).error);
  assert.ok(generate({ teamIds: [1, 2], startDate: '2026-09-04', days: [] }).error);
});

test('same seed gives the same schedule', () => {
  const o = { teamIds: [1, 2, 3, 4], startDate: '2026-09-04', days: [5, 6], meetings: 2, seed: 9 };
  assert.deepEqual(generate(o).games, generate(o).games);
});

// ---------------------------------------------------------------------------
// Matchups by division, and scheduling from teams' home dates
// ---------------------------------------------------------------------------
// two divisions of four
const teams = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, division_id: i < 4 ? 1 : 2, abbr: `T${i + 1}` }));
const M = { mode: 'division', div: 4, other: 2 };

function check(gamesList, matchups = M, list = teams) {
  const pair = new Map(), day = new Set();
  for (const g of gamesList) {
    for (const t of [g.home_team_id, g.away_team_id]) {
      const k = `${t}@${g.date}`;
      assert.ok(!day.has(k), `team ${t} plays twice on ${g.date}`);
      day.add(k);
    }
    const k = `${g.home_team_id}>${g.away_team_id}`;
    pair.set(k, (pair.get(k) || 0) + 1);
  }
  const m = S.normalizeMatchups(matchups);
  for (const a of list) for (const b of list) {
    if (a.id >= b.id) continue;
    const n = S.gamesBetween(m, a, b);
    const ab = pair.get(`${a.id}>${b.id}`) || 0, ba = pair.get(`${b.id}>${a.id}`) || 0;
    assert.equal(ab + ba, n, `${a.abbr} and ${b.abbr} meet ${n} times`);
    assert.ok(Math.abs(ab - ba) <= 1, `${a.abbr} and ${b.abbr} split home and away`);
  }
}
// home dates that are known to work: every team's home dates from a game-night schedule
function slotsFrom(gamesList) {
  return gamesList.map((g, i) => ({ id: i + 1, team_id: g.home_team_id, date: g.date, time: g.time, venue: null, opponent_id: null }));
}
const nights = S.generate({ teams, matchups: M, startDate: '2026-10-02', endDate: '2027-03-20', days: [5, 6, 0], times: { 5: '19:30', 6: '19:00', 0: '14:00' }, seed: 4 });

test('matchups: 2 home and 2 away against the division, 1 and 1 against the other', () => {
  const needs = S.teamNeeds(teams, M);
  for (const t of teams) assert.deepEqual(needs.get(t.id), { games: 20, homeMin: 10, homeMax: 10, home: 10 });
  assert.equal(S.splitText(4), '2 home and 2 away');
  assert.equal(S.splitText(3), '1 or 2 at home');
  assert.deepEqual(S.normalizeMatchups({ mode: 'all', all: '3' }), { mode: 'all', div: 4, other: 2, all: 3 });
  assert.equal(S.normalizeMatchups({ div: 40 }).div, 12);
});

test('game nights use the division matchups', () => {
  assert.equal(nights.unscheduled, 0);
  assert.equal(nights.games.length, 80);
  check(nights.games);
  // odd numbers still balance home games across the league
  const odd = S.generate({ teams, matchups: { mode: 'division', div: 3, other: 1 }, startDate: '2026-10-02', days: [5, 6], times: {}, seed: 2 });
  check(odd.games, { mode: 'division', div: 3, other: 1 });
  const home = new Map();
  for (const g of odd.games) home.set(g.home_team_id, (home.get(g.home_team_id) || 0) + 1);
  const hs = [...home.values()];
  assert.ok(Math.max(...hs) - Math.min(...hs) <= 1, `home games ${hs}`);
  // the old call (everyone N times) still works
  const old = S.generate({ teamIds: [1, 2, 3, 4], startDate: '2026-10-02', days: [5], times: {}, meetings: 2, seed: 1 });
  assert.equal(old.games.length, 12);
});

test('home dates: every home date gets an opponent that is free that day', () => {
  const slots = slotsFrom(nights.games);
  const r = S.fromHomeDates({ teams, slots, matchups: M, seed: 3 });
  assert.equal(r.unplacedCount, 0);
  assert.equal(r.unused.length, 0);
  assert.equal(r.games.length, 80);
  check(r.games);
  // every game is on one of the home team's dates, with its time
  const byTeamDay = new Map(slots.map(s => [`${s.team_id}@${s.date}`, s]));
  for (const g of r.games) {
    const s = byTeamDay.get(`${g.home_team_id}@${g.date}`);
    assert.ok(s, `game on a home date of team ${g.home_team_id}`);
    assert.equal(g.time, s.time);
    assert.equal(g.home_date_id, s.id);
  }
  for (const p of r.perTeam) { assert.equal(p.home, 10); assert.equal(p.away, 10); }
  // the same seed gives the same schedule
  const again = S.fromHomeDates({ teams, slots, matchups: M, seed: 3 });
  assert.deepEqual(again.games, r.games);
});

test('home dates: extra dates stay open, fixed opponents and existing games count', () => {
  const slots = slotsFrom(nights.games);
  // two spare dates for T1 on days nobody plays
  slots.push({ id: 901, team_id: 1, date: '2027-04-02', time: '19:00' }, { id: 902, team_id: 1, date: '2027-04-09', time: '19:00' });
  // T2 has a game already arranged against T5 on one of its home dates
  const s2 = slots.find(s => s.team_id === 2);
  s2.opponent_id = 5;
  // three games are already on the schedule
  const existing = nights.games.filter(g => g.home_team_id === 3).slice(0, 3);
  const r = S.fromHomeDates({ teams, slots, matchups: M, existing, seed: 5 });
  assert.equal(r.unplacedCount, 0);
  assert.equal(r.existing, 3);
  assert.equal(r.games.length, 77);
  check([...r.games, ...existing]);
  const fixed = r.games.find(g => g.fixed);
  assert.deepEqual([fixed.date, fixed.home_team_id, fixed.away_team_id], [s2.date, 2, 5]);
  assert.equal(r.unused.length, 2);
  assert.ok(r.unused.every(u => u.team_id === 1));
  // a game of another type blocks the day without counting
  const blocked = [{ home_team_id: 4, away_team_id: 8, date: nights.games.find(g => g.home_team_id === 4).date }];
  const rb = S.fromHomeDates({ teams, slots: slotsFrom(nights.games), matchups: M, blocked, seed: 5 });
  assert.ok(!rb.games.some(g => g.date === blocked[0].date && [g.home_team_id, g.away_team_id].some(t => t === 4 || t === 8)));
});

test('home dates: a team without enough dates, and a crowded day, are reported', () => {
  const slots = slotsFrom(nights.games).filter((s, i, a) => !(s.team_id === 1 && a.filter(x => x.team_id === 1).indexOf(s) < 2));
  const r = S.fromHomeDates({ teams, slots, matchups: M, seed: 1 });
  assert.equal(r.unplacedCount, 2);
  assert.ok(r.unplaced.every(u => u.home_team_id === 1 && /needs more home dates/.test(u.reason)), JSON.stringify(r.unplaced));
  // five of eight teams at home on the same day: only four games can be played
  const crowd = [1, 2, 3, 4, 5].map((t, i) => ({ id: 500 + i, team_id: t, date: '2027-05-01', time: '19:00' }));
  const rc = S.fromHomeDates({ teams, slots: [...slotsFrom(nights.games), ...crowd], matchups: M, seed: 1 });
  assert.ok(rc.warnings.some(w => /2027-05-01: 5 teams have a home date, but only 4 games/.test(w)), rc.warnings.join(' | '));
  const none = S.fromHomeDates({ teams, slots: [], matchups: M });
  assert.equal(none.unplacedCount, 80);
  assert.match(none.unplaced[0].reason, /has no home dates/);
});

test('home dates are entered, edited, imported and summarised', () => {
  seed.seedBlank({ adminPassword: 'test-password' });
  const season = currentSeason();
  const div = get('SELECT id FROM divisions ORDER BY id LIMIT 1').id;
  const mk = abbr => insert('teams', { slug: abbr.toLowerCase(), city: abbr, name: 'Club', abbr, division_id: div, primary_color: '#123456', secondary_color: '#ffffff', active: 1, arena: `${abbr} Arena` });
  const [a, b, c] = ['AAA', 'BBB', 'CCC'].map(mk);

  assert.equal(hd.parseTime('7:30 PM'), '19:30');
  assert.equal(hd.parseTime('7pm'), '19:00');
  assert.equal(hd.parseTime('12:15 am'), '00:15');
  assert.equal(hd.parseTime('19:05'), '19:05');
  assert.equal(hd.parseTime(''), null);
  assert.throws(() => hd.parseTime('25:00'));
  assert.equal(hd.parseDate('2026/10/3'), '2026-10-03');
  assert.equal(hd.parseDate('2026-02-30'), null);
  const pl = hd.parseList('2026-10-03\n2026-10-10 7:30 PM, nope', '19:00');
  assert.deepEqual(pl.rows, [{ date: '2026-10-03', time: '19:00' }, { date: '2026-10-10', time: '19:30' }]);
  assert.deepEqual(pl.errors, ['nope']);
  const wk = hd.weekly({ weekday: 5, from: '2026-10-01', to: '2026-10-31', time: '19:30', skip: '2026-10-16' });
  assert.deepEqual(wk.map(x => x.date), ['2026-10-02', '2026-10-09', '2026-10-23', '2026-10-30']);

  assert.deepEqual(hd.add(season.id, a, wk), { added: 4, existing: 0 });
  assert.deepEqual(hd.add(season.id, a, pl.rows.concat([{ date: '2026-10-02' }])), { added: 2, existing: 1 });
  let rows = hd.list(season.id, a);
  assert.equal(rows.length, 6);
  // move one date and set an opponent; swapping two dates works too
  const [r1, r2] = rows;
  hd.saveRows(season.id, a, rows.map(r => ({ id: r.id, date: r.id === r1.id ? r2.date : r.id === r2.id ? r1.date : r.date, time: r.time, venue: r.venue, opponent_id: r.id === r1.id ? b : null })));
  rows = hd.list(season.id, a);
  assert.equal(rows.find(r => r.id === r1.id).date, r2.date);
  assert.equal(rows.find(r => r.id === r1.id).opponent.abbr, 'BBB');
  assert.throws(() => hd.saveRows(season.id, a, [{ id: r1.id, date: '2026-10-09' }, { id: r2.id, date: '2026-10-09' }]), /listed twice/);
  assert.throws(() => hd.saveRows(season.id, a, [{ id: r1.id, date: '2026-10-09', opponent_id: a }]), /itself/);

  const imp = hd.importCsv(season.id, 'team,date,time,venue,opponent\nBBB,2026-10-04,2:00 PM,,\nBBB,2026-10-11,19:00,Rink 2,CCC\nZZZ,2026-10-12,,,\nCCC,2026-13-01,,,\n', null);
  assert.deepEqual([imp.added, imp.updated, imp.errors], [2, 0, [4, 5]]);
  assert.equal(get('SELECT venue FROM home_dates WHERE team_id = ? AND date = ?', b, '2026-10-11').venue, 'Rink 2');
  // a team manager's import only touches their own team
  const own = hd.importCsv(season.id, 'date,time\n2026-10-05,18:00\n', c);
  assert.equal(own.added, 1);
  assert.equal(hd.importCsv(season.id, 'team,date\nAAA,2026-10-06\n', c).errors.length, 1);

  hd.saveMatchups({ mode: 'all', all: 4 });
  const sum = hd.summary(season.id);
  const byAbbr = Object.fromEntries(sum.map(r => [r.team.abbr, r]));
  assert.equal(byAbbr.AAA.need.homeMin, 4);   // 2 opponents x 4 games: 4 at home
  assert.equal(byAbbr.AAA.status, 'extra');
  assert.equal(byAbbr.BBB.status, 'short');
  assert.equal(byAbbr.AAA.fixed, 1);
  assert.equal(hd.slotsFor(season.id, [a, b]).length, 8);
  assert.ok(hd.exportCsv(season.id).startsWith('team,date,time'));
  assert.equal(hd.remove(rows[0].id, b), 0, "can't delete another team's date");
  assert.equal(hd.remove(rows[0].id, a), 1);
  assert.equal(hd.clear(season.id, a), 5);
  assert.equal(all('SELECT * FROM home_dates WHERE team_id = ?', a).length, 0);
});
