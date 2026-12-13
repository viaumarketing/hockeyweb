// Milestones (career totals and big nights) and the record book's winning streaks: pure logic.
import { describe, expect, it } from 'vitest';
import { collapse, detect, milestoneLabel, milestonePhrase, type MilestoneGame, type TotalsMap } from '@/lib/hockey/milestones';
import { winStreaks } from '@/lib/site/records';

const goal = (id: number, playerId: number | null, a1: number | null = null, a2: number | null = null, teamId = 1) =>
  ({ id, teamId, period: 1, elapsed: id * 60, playerId, assist1Id: a1, assist2Id: a2 });
const game = (over: Partial<MilestoneGame> = {}): MilestoneGame => ({ status: 'final', goals: [], goalies: [], lineup: [], penalties: [], ...over });
const everyone = () => true;
const noGoalies = () => false;

describe('milestones', () => {
  it('tells a first goal once (not as a first point too), and a first assist', () => {
    const tot: TotalsMap = new Map();
    const list = detect(game({ goals: [goal(1, 10, 11)] }), tot, 'regular', everyone, noGoalies);
    expect(list.map(m => `${m.playerId}:${m.stat}:${m.n}`)).toEqual(['10:goals:1', '11:points:1']);
    expect(tot.get(10)).toMatchObject({ gp: 1, g: 1, pts: 1 });
    expect(tot.get(11)).toMatchObject({ a: 1, pts: 1 });
  });

  it('finds a hat trick, then keeps only the biggest night', () => {
    const tot: TotalsMap = new Map([[10, { gp: 5, g: 5, a: 0, pts: 5, w: 0, so: 0 }]]);
    const list = detect(game({ goals: [goal(1, 10), goal(2, 10), goal(3, 10), goal(4, 10)] }), tot, 'regular', everyone, noGoalies);
    const nights = collapse(list).filter(m => m.kind === 'night');
    expect(nights.map(m => milestoneLabel(m, 'regular'))).toEqual(['Four-goal game']);
    expect(list.filter(m => m.kind === 'night' && m.stat === 'goals').map(m => m.n)).toEqual([3, 4]);
  });

  it('counts games played, goalie wins and shutouts, and leaves out goalies who never played', () => {
    const tot: TotalsMap = new Map([[20, { gp: 99, g: 0, a: 0, pts: 0, w: 24, so: 4 }], [21, { gp: 0, g: 0, a: 0, pts: 0, w: 0, so: 0 }]]);
    const g = game({
      lineup: [{ playerId: 20, teamId: 1 }, { playerId: 21, teamId: 1 }],
      goalies: [{ playerId: 20, teamId: 1, toi: 3600, decision: 'W', so: 1 }],
    });
    const list = detect(g, tot, 'regular', everyone, pid => pid === 20 || pid === 21);
    expect(list.map(m => milestoneLabel(m, 'regular'))).toEqual(['100th career game', '25th career win', '5th career shutout']);
    expect(tot.get(21)?.gp).toBe(0);
  });

  it('only tells career milestones of eligible players, but big nights for anyone', () => {
    const list = detect(game({ goals: [goal(1, 10), goal(2, 10), goal(3, 10)] }), new Map(), 'playoff', () => false, noGoalies);
    expect(list.every(m => m.kind === 'night')).toBe(true);
    expect(milestoneLabel({ kind: 'career', stat: 'goals', n: 10 }, 'playoff')).toBe('10th career playoff goal');
    expect(milestoneLabel({ kind: 'career', stat: 'goals', n: 1 }, 'playoff')).toBe('First playoff goal');
  });

  it('words milestones for a recap', () => {
    expect(milestonePhrase({ kind: 'career', stat: 'goals', n: 1 }, 'regular')).toBe('scored a first career goal');
    expect(milestonePhrase({ kind: 'career', stat: 'shutouts', n: 1 }, 'regular')).toBe('posted a first career shutout');
    expect(milestonePhrase({ kind: 'career', stat: 'gp', n: 100 }, 'regular')).toBe('played a 100th career game');
    expect(milestonePhrase({ kind: 'career', stat: 'points', n: 50 }, 'regular')).toBe('reached 50 career points');
    expect(milestonePhrase({ kind: 'night', stat: 'goals', n: 3 }, 'regular')).toBe('had a hat trick');
  });
});

describe('winStreaks', () => {
  it('counts each team’s longest run of wins; a tie or a loss ends it', () => {
    const W = (h: number, a: number, winner: number | null) => ({ homeTeamId: h, awayTeamId: a, winner });
    const best = winStreaks([W(1, 2, 1), W(1, 3, 1), W(2, 1, null), W(1, 2, 1), W(3, 1, 1), W(1, 2, 1), W(2, 3, 2)]);
    expect(best.get(1)).toBe(3);
    expect(best.get(2)).toBe(1);
    expect(best.get(3) ?? 0).toBe(0);
  });
});
