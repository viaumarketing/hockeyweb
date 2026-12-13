import { describe, expect, it } from 'vitest';
import { dayOfWeek } from '@/lib/dates';
import { fromHomeDates, generateNights, normalizeMatchups, roundRobin, splitText, teamNeeds, type GenTeam } from '@/lib/office/schedule-gen';

const teams = (n: number, divs = 1): GenTeam[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, divisionId: (i % divs) + 1 }));
const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

describe('roundRobin', () => {
  it('pairs every team with every other once, nobody twice in a round', () => {
    for (const n of [4, 5, 6, 7]) {
      const rounds = roundRobin(Array.from({ length: n }, (_, i) => i + 1));
      const seen = new Map<string, number>();
      for (const r of rounds) {
        const inRound = r.flatMap(p => [p.home, p.away]);
        expect(new Set(inRound).size).toBe(inRound.length);
        for (const p of r) seen.set(pairKey(p.home, p.away), (seen.get(pairKey(p.home, p.away)) || 0) + 1);
      }
      expect(seen.size).toBe((n * (n - 1)) / 2);
      expect([...seen.values()].every(v => v === 1)).toBe(true);
    }
  });
});

describe('matchups', () => {
  it('clamps and fills in the settings', () => {
    expect(normalizeMatchups({ mode: 'all', all: '30', div: '', other: -2 })).toEqual({ mode: 'all', div: 4, other: 0, all: 12 });
    expect(splitText(4)).toBe('2 home and 2 away');
    expect(splitText(3)).toBe('1 or 2 at home');
  });
  it('counts each team’s games and home games', () => {
    const need = teamNeeds(teams(6, 2), { mode: 'division', div: 4, other: 2, all: 0 });
    // 2 division rivals × 4 + 3 others × 2
    expect(need.get(1)).toMatchObject({ games: 14, homeMin: 7, homeMax: 7 });
  });
});

describe('generateNights', () => {
  const base = { teams: teams(6), matchups: normalizeMatchups({ mode: 'all', all: 2 }), startDate: '2027-01-01', days: [5, 6], times: { 5: '19:30', 6: '18:00' } as Record<number, string>, seed: 3 };

  it('makes N round robins on the chosen weekdays, balanced home and away', () => {
    const r = generateNights(base);
    expect(r.error).toBeUndefined();
    expect(r.unscheduled).toBe(0);
    expect(r.games).toHaveLength(30); // 15 pairs × 2
    const pairs = new Map<string, { home: number[] }>();
    for (const g of r.games) {
      expect([5, 6]).toContain(dayOfWeek(g.date));
      expect(g.time).toBe(dayOfWeek(g.date) === 5 ? '19:30' : '18:00');
      const k = pairKey(g.homeTeamId, g.awayTeamId);
      pairs.set(k, { home: [...(pairs.get(k)?.home || []), g.homeTeamId] });
    }
    // every pair meets twice, once at each rink
    for (const p of pairs.values()) expect(new Set(p.home).size).toBe(2);
    for (const t of base.teams) expect(r.games.filter(g => g.homeTeamId === t.id)).toHaveLength(5);
    // nobody plays twice on one date
    const byDay = new Map<string, number[]>();
    for (const g of r.games) byDay.set(g.date, [...(byDay.get(g.date) || []), g.homeTeamId, g.awayTeamId]);
    for (const ids of byDay.values()) expect(new Set(ids).size).toBe(ids.length);
  });

  it('skips blackout dates and reports games that do not fit', () => {
    const r = generateNights({ ...base, skip: ['2027-01-01', '2027-01-02'] });
    expect(r.games.some(g => g.date === '2027-01-01' || g.date === '2027-01-02')).toBe(false);
    const short = generateNights({ ...base, endDate: '2027-01-09' });
    expect(short.unscheduled).toBeGreaterThan(0);
    expect(short.games.every(g => g.date <= '2027-01-09')).toBe(true);
  });

  it('is the same with the same seed', () => {
    expect(generateNights(base).games).toEqual(generateNights(base).games);
  });

  it('explains what is missing', () => {
    expect(generateNights({ ...base, days: [] }).error).toMatch(/game day/);
    expect(generateNights({ ...base, teams: teams(1) }).error).toMatch(/two teams/);
  });
});

describe('fromHomeDates', () => {
  it('gives every home date a visitor without double-booking a team', () => {
    const ts = teams(4);
    const slots = [];
    let id = 1;
    // each team: 3 home dates (every pair meets twice → 3 home games each)
    for (const t of ts) for (let w = 0; w < 3; w++) slots.push({ id: id++, teamId: t.id, date: `2027-01-${String(1 + w * 7 + t.id).padStart(2, '0')}`, time: '19:00' });
    const r = fromHomeDates({ teams: ts, slots, matchups: { mode: 'all', all: 2, div: 0, other: 0 }, seed: 5 }, Date.now() + 3000);
    expect(r.error).toBeUndefined();
    expect(r.games).toHaveLength(12);
    expect(r.unplacedCount).toBe(0);
    const byDay = new Map<string, number[]>();
    for (const g of r.games) byDay.set(g.date, [...(byDay.get(g.date) || []), g.homeTeamId, g.awayTeamId]);
    for (const ids of byDay.values()) expect(new Set(ids).size).toBe(ids.length);
    for (const t of ts) expect(r.games.filter(g => g.awayTeamId === t.id)).toHaveLength(3);
  });
});
