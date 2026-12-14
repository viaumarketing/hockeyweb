// Players of the week and month, the rules: weeks run Monday to Sunday, months are calendar months,
// and the stats rank and pick four different players.
import { describe, expect, it } from 'vitest';
import {
  endedPeriods, monthOf, periodName, periodsOf, pickStars, rankBoard, starShort, starStats, starsOn, starSummary, weekOf, type StarCandidate,
} from '@/lib/people/star-rules';

const sk = (playerId: number, position: string, line: Partial<StarCandidate['line']>, rookie = false): StarCandidate => ({
  playerId, teamId: 1, name: `P${playerId}`, lastName: `P${playerId}`, position, rookie, line: { gp: 2, g: 0, a: 0, pts: 0, ...line },
});
const gk = (playerId: number, line: Partial<StarCandidate['line']>, toi = 7200, rookie = false) => ({ ...sk(playerId, 'G', { ...line }, rookie), toi });

describe('weeks and months', () => {
  it('runs a week from Monday to Sunday', () => {
    expect(weekOf('2026-12-14')).toEqual({ start: '2026-12-14', end: '2026-12-20' }); // a Monday
    expect(weekOf('2026-12-13')).toEqual({ start: '2026-12-07', end: '2026-12-13' }); // a Sunday
    expect(weekOf('2027-01-01')).toEqual({ start: '2026-12-28', end: '2027-01-03' });
  });

  it('knows each month’s last day', () => {
    expect(monthOf('2026-12-14')).toEqual({ start: '2026-12-01', end: '2026-12-31' });
    expect(monthOf('2027-02-10')).toEqual({ start: '2027-02-01', end: '2027-02-28' });
    expect(monthOf('2028-02-29')).toEqual({ start: '2028-02-01', end: '2028-02-29' });
  });

  it('finds the week and month that just ended', () => {
    expect(endedPeriods('2026-12-14')).toEqual({ week: { start: '2026-12-07', end: '2026-12-13' }, month: { start: '2026-11-01', end: '2026-11-30' } });
    expect(endedPeriods('2026-12-20').week).toEqual({ start: '2026-12-07', end: '2026-12-13' }); // Sunday: this week isn't over
    expect(endedPeriods('2027-01-01').month).toEqual({ start: '2026-12-01', end: '2026-12-31' });
  });

  it('lists the weeks with games, newest first, once each', () => {
    expect(periodsOf('week', ['2026-12-02', '2026-12-08', '2026-12-12', '2026-12-01']).map(r => r.start)).toEqual(['2026-12-07', '2026-11-30']);
    expect(periodsOf('month', ['2026-11-30', '2026-12-02']).map(r => r.start)).toEqual(['2026-12-01', '2026-11-01']);
  });

  it('names them', () => {
    expect(periodName('week', '2026-12-07', '2026-12-13')).toBe('Dec 7–13, 2026');
    expect(periodName('week', '2026-11-30')).toBe('Nov 30 – Dec 6, 2026');
    expect(periodName('week', '2026-12-28')).toBe('Dec 28, 2026 – Jan 3, 2027');
    expect(periodName('month', '2026-12-01')).toBe('December 2026');
  });

  it('is on unless the league turned it off', () => {
    expect(starsOn({ settings: {} }, 'week')).toBe(true);
    expect(starsOn({ settings: { stars: { week: false } } }, 'week')).toBe(false);
    expect(starsOn({ settings: { stars: { week: false } } }, 'month')).toBe(true);
  });
});

describe('the picks', () => {
  const skaters = [
    sk(1, 'C', { g: 2, a: 2, pts: 4 }),
    sk(2, 'LW', { g: 1, a: 3, pts: 4 }, true),
    sk(3, 'D', { g: 1, a: 2, pts: 3 }, true),
    sk(4, 'D', { g: 0, a: 2, pts: 2 }),
    sk(5, 'RW', { g: 1, a: 1, pts: 2 }, true),
    sk(6, 'G', { a: 1, pts: 1 }), // a goalie's assist: never a skater pick
    sk(7, 'C', {}), // no points: no pick
  ];
  const goalies = [
    gk(10, { w: 2, l: 0, so: 0, sa: 60, ga: 5, svPct: 55 / 60, gaa: 2.5 }),
    gk(11, { w: 1, l: 0, so: 1, sa: 30, ga: 0, svPct: 1, gaa: 0 }),
    gk(12, { w: 1, l: 0, so: 1, sa: 20, ga: 0, svPct: 1, gaa: 0 }, 900), // fifteen minutes: too few
  ];
  const board = rankBoard(skaters, goalies, 2160);

  it('ranks skaters by points, then goals, and goalies by wins and shutouts, then save percentage', () => {
    expect(board.forward.map(c => c.playerId)).toEqual([1, 2, 5]);
    expect(board.defence.map(c => c.playerId)).toEqual([3, 4]);
    expect(board.rookie.map(c => c.playerId)).toEqual([2, 3, 5]);
    // 2 wins = 1 win and 1 shutout; the save percentage decides
    expect(board.goalie.map(c => c.playerId)).toEqual([11, 10]);
  });

  it('picks four different players: a rookie already picked leaves the rookie pick to the next', () => {
    const p = pickStars(rankBoard([sk(1, 'C', { g: 3, a: 2, pts: 5 }, true), ...skaters.slice(1)], goalies, 2160));
    expect(p.forward?.playerId).toBe(1);
    expect(p.defence?.playerId).toBe(3);
    expect(p.rookie?.playerId).toBe(2);
    expect(p.goalie?.playerId).toBe(11);
  });

  it('keeps the office’s own choices, which no other pick takes, and a pick left out', () => {
    const p = pickStars(board, { forward: 2, rookie: null });
    expect(p.forward).toBeUndefined();
    expect(p.rookie).toBeUndefined();
    expect(p.defence?.playerId).toBe(3);
    // player 2 is the office's forward and player 3 the defenceman: the rookie is the next one
    expect(pickStars(board, { forward: 2 }).rookie?.playerId).toBe(5);
  });

  it('falls back to a rookie goalie when no rookie skater scored', () => {
    const b = rankBoard([sk(1, 'C', { g: 1, pts: 1 })], [gk(10, { w: 1, sa: 30, ga: 1, svPct: 29 / 30, gaa: 1 }), gk(11, { w: 1, sa: 30, ga: 2, svPct: 28 / 30, gaa: 2 }, 3600, true)], 2160);
    const p = pickStars(b);
    expect(p.goalie?.playerId).toBe(10);
    expect(p.rookie?.playerId).toBe(11);
    expect(p.defence).toBeUndefined();
  });

  it('reads as numbers and words', () => {
    expect(starStats({ gp: 3, g: 4, a: 3, pts: 7, pm: 3 })).toEqual([
      { k: 'GP', v: '3' }, { k: 'G', v: '4' }, { k: 'A', v: '3' }, { k: 'PTS', v: '7' }, { k: '+/-', v: '+3' },
    ]);
    expect(starSummary({ gp: 1, g: 1, a: 0, pts: 1 })).toBe('1 goal and 0 assists (1 point) in 1 game');
    expect(starStats({ gp: 2, w: 2, l: 0, otl: 0, so: 1, sa: 50, ga: 1, svPct: 0.98, gaa: 0.5 }).map(s => s.v)).toEqual(['2', '2-0-0', '.980', '0.50', '1']);
    expect(starSummary({ gp: 2, w: 1, l: 1, otl: 0, so: 0, sa: 50, ga: 5, svPct: 0.9, gaa: 2.5 })).toBe('1-1-0, .900 save percentage, 2.50 GAA in 2 games');
    expect(starShort({ gp: 3, g: 4, a: 3, pts: 7 })).toBe('4 G, 3 A, 7 PTS');
    expect(starShort({ gp: 2, w: 2, l: 0, otl: 0, so: 1, svPct: 0.98 })).toBe('2-0-0, .980 SV%, 1 SO');
  });
});
