'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generate, roundRobin } = require('../src/lib/schedule');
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
