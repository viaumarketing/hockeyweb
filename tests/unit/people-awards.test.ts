import { describe, expect, it } from 'vitest';
import { AUTO, isAuto, STARTERS, statsPick, topTied, type GoalieLike, type SeasonNumbers, type SkaterLike, type TeamLine } from '@/lib/people/award-rules';

const sk = (playerId: number, teamId: number, position: string, g: number, a: number, gp = 12): SkaterLike => ({ playerId, teamId, position, gp, g, a, pts: g + a });
const gl = (playerId: number, teamId: number, gp: number, w: number, gaa: number | null, svPct: number | null): GoalieLike => ({ playerId, teamId, gp, w, gaa, svPct });
const team = (teamId: number, gp: number, pts: number, w: number, l: number, otl = 0): TeamLine => ({ teamId, gp, pts, w, l, otl, sol: 0, t: 0 });

const season = (over: Partial<SeasonNumbers> = {}): SeasonNumbers => ({
  standings: [team(1, 20, 30, 14, 4, 2), team(2, 20, 22, 10, 8, 2)],
  skaters: [sk(1, 1, 'C', 8, 12), sk(2, 2, 'LW', 10, 10), sk(3, 1, 'D', 4, 9), sk(4, 2, 'D', 5, 8), sk(5, 1, 'G', 0, 25)],
  goalies: [gl(5, 1, 12, 9, 2.5, 0.905), gl(6, 2, 2, 2, 1.0, 0.96), gl(7, 2, 8, 5, 2.1, 0.92)],
  playoffSkaters: [],
  championId: null,
  regularOver: false,
  ...over,
});

describe('the best, with ties', () => {
  it('keeps every row tied for the best and skips those without a value', () => {
    const rows = [{ k: 'a', v: 3, g: 1 }, { k: 'b', v: 5, g: 1 }, { k: 'c', v: 5, g: 2 }, { k: 'd', v: null, g: 9 }];
    expect(topTied(rows, r => r.v).map(r => r.k)).toEqual(['b', 'c']);
    expect(topTied(rows, r => r.v, r => r.g).map(r => r.k)).toEqual(['c']);
    expect(topTied([{ v: null }], r => r.v)).toEqual([]);
    expect(topTied([], () => 1)).toEqual([]);
  });
});

describe('awards the stats decide', () => {
  it('gives the scoring title to the most points, a tie to more goals, and never to a goalie', () => {
    // the goalie has 25 points; players 1 and 2 have 20 each, player 2 more goals
    expect(statsPick('points', season())).toEqual({ winners: [{ playerId: 2, teamId: 2, note: '10 goals, 10 assists, 20 points' }], decided: false });
    expect(statsPick('points', season({ regularOver: true })).decided).toBe(true);
    const tied = season({ skaters: [sk(1, 1, 'C', 10, 10), sk(2, 2, 'LW', 10, 10)] });
    expect(statsPick('points', tied).winners.map(w => w.playerId)).toEqual([1, 2]);
  });

  it('counts goals, points on defence and goalie wins', () => {
    expect(statsPick('goals', season()).winners).toEqual([{ playerId: 2, teamId: 2, note: '10 goals in 12 games' }]);
    // 13 points each on defence: the tie goes to more goals, and a true tie stays one
    expect(statsPick('defence', season()).winners.map(w => w.playerId)).toEqual([4]);
    expect(statsPick('defence', season({ skaters: [sk(3, 1, 'D', 4, 9), sk(4, 2, 'D', 4, 9)] })).winners.map(w => w.playerId)).toEqual([3, 4]);
    expect(statsPick('wins', season()).winners).toEqual([{ playerId: 5, teamId: 1, note: '9 wins in 12 games' }]);
  });

  it('keeps goalies who played too little out of the averages', () => {
    // 20 games: a goalie needs 6; the 1.00 average in 2 games doesn't count
    expect(statsPick('gaa', season()).winners).toEqual([{ playerId: 7, teamId: 2, note: '2.10 goals-against average, .920 save percentage, 8 games' }]);
    expect(statsPick('svp', season()).winners.map(w => w.playerId)).toEqual([7]);
    expect(statsPick('gaa', season({ goalies: [gl(6, 2, 2, 2, 1.0, 0.96)] }))).toEqual({ winners: [], decided: false });
  });

  it('names the first-place team, decided once every game is played', () => {
    expect(statsPick('first', season())).toEqual({ winners: [{ playerId: null, teamId: 1, note: '30 points, 14-4-2' }], decided: false });
    expect(statsPick('first', season({ regularOver: true })).decided).toBe(true);
    expect(statsPick('first', season({ standings: [team(1, 0, 0, 0, 0)] }))).toEqual({ winners: [], decided: false });
  });

  it('waits for the playoffs for the champion and the playoff scoring leader', () => {
    expect(statsPick('champion', season())).toEqual({ winners: [], decided: false });
    expect(statsPick('champion', season({ championId: 2 }))).toEqual({ winners: [{ playerId: null, teamId: 2, note: '' }], decided: true });
    const playoffs = season({ playoffSkaters: [sk(1, 1, 'C', 3, 4, 5), sk(2, 2, 'LW', 2, 1, 4)] });
    expect(statsPick('playoff_points', playoffs)).toEqual({ winners: [{ playerId: 1, teamId: 1, note: '3 goals, 4 assists, 7 points' }], decided: false });
    expect(statsPick('playoff_points', { ...playoffs, championId: 1 }).decided).toBe(true);
  });

  it('has nobody before anyone scores', () => {
    const empty = season({ standings: [], skaters: [sk(1, 1, 'C', 0, 0)], goalies: [] });
    for (const key of Object.keys(AUTO)) expect(statsPick(key, empty).winners).toEqual([]);
  });

  it('starts a league with awards the stats know', () => {
    for (const s of STARTERS) if (s.auto) expect(isAuto(s.auto)).toBe(true);
    expect(isAuto('toString')).toBe(false);
    expect(isAuto(7)).toBe(false);
  });
});
