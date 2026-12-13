// The checks on a final score typed in the office (no scoresheet).
import { describe, expect, it } from 'vitest';
import { finalScoreProblem } from '@/lib/office/games';

const today = '2026-11-10';
type G = { gameType: 'regular' | 'playoff'; date: string };
const reg: G = { gameType: 'regular', date: '2026-11-06' };
const po: G = { gameType: 'playoff', date: '2026-11-06' };
const check = (g: G, homeScore: number, awayScore: number, finalType: 'REG' | 'OT' | 'SO', shootout = true) =>
  finalScoreProblem(g, { homeScore, awayScore, finalType }, { today, shootout });

describe('final score checks', () => {
  it('takes an ordinary result, a tie in regulation and a one-goal win after regulation', () => {
    expect(check(reg, 4, 1, 'REG')).toBeNull();
    expect(check(reg, 2, 2, 'REG')).toBeNull();
    expect(check(reg, 3, 2, 'OT')).toBeNull();
    expect(check(reg, 2, 3, 'SO')).toBeNull();
    expect(check({ ...reg, date: today }, 0, 0, 'REG')).toBeNull();
  });

  it('refuses goals out of range and games not played yet', () => {
    expect(check(reg, -1, 0, 'REG')).toMatch(/0 to 99/);
    expect(check(reg, 1.5, 0, 'REG')).toMatch(/0 to 99/);
    expect(check(reg, 100, 0, 'REG')).toMatch(/0 to 99/);
    expect(check({ ...reg, date: '2026-11-11' }, 1, 0, 'REG')).toMatch(/hasn’t been played/);
  });

  it('needs a winner after regulation and in the playoffs', () => {
    expect(check(reg, 2, 2, 'OT')).toMatch(/can’t be tied/);
    expect(check(reg, 4, 2, 'OT')).toMatch(/one goal/);
    expect(check(po, 1, 1, 'REG')).toMatch(/needs a winner/);
    expect(check(po, 3, 2, 'OT')).toBeNull();
  });

  it('has no shootout in the playoffs or where the league plays none', () => {
    expect(check(po, 3, 2, 'SO')).toMatch(/no shootout/);
    expect(check(reg, 3, 2, 'SO', false)).toMatch(/no shootout/);
  });
});
