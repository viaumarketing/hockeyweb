import { describe, expect, it } from 'vitest';
import { analyzeGame, resultFor, type EventLike, type GameLike } from '@/lib/hockey/analyze';
import { defaultRules } from '@/lib/hockey/penalties';
import { DEFAULT_SETTINGS } from '@/lib/hockey/settings';

const H = 1;
const A = 2;
const rules = defaultRules();
const minor = rules.classes.find(c => c.name === 'Minor')!;
const misconduct = rules.classes.find(c => c.name === 'Misconduct')!;

function game(over: Partial<GameLike> = {}): GameLike {
  return {
    id: 100, gameType: 'regular', status: 'final', period: 3, intermission: false, clockMode: 'run', clockRemainingMs: 0,
    clockRunning: false, clockStartedAt: null, homeTeamId: H, awayTeamId: A, homeScore: 0, awayScore: 0, finalType: 'REG', ...over,
  };
}

let nextId = 1;
function ev(type: string, teamId: number, period: number, elapsed: number, over: Partial<EventLike> = {}): EventLike {
  return {
    id: nextId++, type, teamId, period, elapsed, playerId: null, assist1Id: null, assist2Id: null, strength: 'EV',
    penaltyClassId: null, infraction: null, pim: null, servedById: null, ...over,
  };
}
const goal = (teamId: number, period: number, elapsed: number, playerId: number, over: Partial<EventLike> = {}) => ev('goal', teamId, period, elapsed, { playerId, ...over });
const inNet = (teamId: number, period: number, elapsed: number, playerId: number | null) => ev('goalie', teamId, period, elapsed, { playerId });

describe('analyzeGame', () => {
  it('keeps the running score and finds the game-winning goal', () => {
    const events = [
      inNet(H, 1, 0, 31), inNet(A, 1, 0, 32),
      goal(H, 1, 300, 10), goal(A, 1, 600, 20), goal(H, 2, 100, 11), goal(H, 3, 50, 12), goal(A, 3, 900, 21),
    ];
    const an = analyzeGame(game({ homeScore: 3, awayScore: 2 }), events, [], DEFAULT_SETTINGS, rules);
    expect(an.goals.map(g => `${g.homeScore}-${g.awayScore}`)).toEqual(['1-0', '1-1', '2-1', '3-1', '3-2']);
    // the loser scored 2: the winner's 3rd goal is the winner
    expect(an.goals.find(g => g.gwg)?.playerId).toBe(12);
    expect(an.winner).toBe(H);
    expect(an.scoreByPeriod[H]).toEqual({ 1: 1, 2: 1, 3: 1 });
    expect(an.end).toBe(3600);
  });

  it('gives each goalie time, shots against, goals against and a decision', () => {
    const events = [
      inNet(H, 1, 0, 31), inNet(A, 1, 0, 32),
      goal(A, 1, 200, 20), inNet(A, 2, 0, 33), // away changes goalie for the 2nd
      goal(H, 2, 300, 10), goal(H, 3, 400, 11),
    ];
    const shots = [
      { teamId: H, period: 1, shots: 10 }, { teamId: H, period: 2, shots: 12 }, { teamId: H, period: 3, shots: 8 },
      { teamId: A, period: 1, shots: 9 }, { teamId: A, period: 2, shots: 7 }, { teamId: A, period: 3, shots: 5 },
    ];
    const an = analyzeGame(game({ homeScore: 2, awayScore: 1 }), events, shots, DEFAULT_SETTINGS, rules);
    const g31 = an.goalies.find(g => g.playerId === 31)!;
    const g32 = an.goalies.find(g => g.playerId === 32)!;
    const g33 = an.goalies.find(g => g.playerId === 33)!;
    expect(g31).toMatchObject({ toi: 3600, sa: 21, ga: 1, decision: 'W', so: 0 });
    expect(g32).toMatchObject({ toi: 1200, sa: 10, ga: 0, decision: null });
    expect(g33).toMatchObject({ toi: 2400, sa: 20, ga: 2, decision: 'L' });
    expect(an.shotTotals).toEqual({ [H]: 30, [A]: 21 });
  });

  it('counts a shutout and leaves empty-net goals off the goalie', () => {
    const events = [
      inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 2, 100, 10),
      inNet(A, 3, 1100, null), goal(H, 3, 1150, 11), // net empty: an empty-net goal
    ];
    const shots = [{ teamId: H, period: 1, shots: 10 }, { teamId: A, period: 1, shots: 6 }];
    const an = analyzeGame(game({ homeScore: 2, awayScore: 0 }), events, shots, DEFAULT_SETTINGS, rules);
    const g31 = an.goalies.find(g => g.playerId === 31)!;
    const g32 = an.goalies.find(g => g.playerId === 32)!;
    expect(g31.so).toBe(1);
    expect(an.goals[1].emptyNet).toBe(true);
    expect(g32.ga).toBe(1);
    expect(g32.sa).toBe(9); // 10 shots less the empty-net goal
    expect(g32.toi).toBe(3500);
  });

  it('gives the overtime loser an OTL and ends the game at the winning goal', () => {
    const events = [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 1, 60, 10), goal(A, 3, 1000, 20), goal(A, 4, 125, 21)];
    const an = analyzeGame(game({ homeScore: 1, awayScore: 2, finalType: 'OT' }), events, [], DEFAULT_SETTINGS, rules);
    expect(an.end).toBe(3600 + 125);
    expect(an.goalies.find(g => g.playerId === 31)?.decision).toBe('OTL');
    expect(an.goalies.find(g => g.playerId === 32)?.decision).toBe('W');
    expect(an.lastPeriod).toBe(4);
  });

  it('decides a shootout at the end of overtime, with no game-winning goal', () => {
    const events = [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 1, 60, 10), goal(A, 2, 60, 20)];
    const an = analyzeGame(game({ homeScore: 2, awayScore: 1, finalType: 'SO' }), events, [], DEFAULT_SETTINGS, rules);
    expect(an.gwgId).toBeNull();
    expect(an.goalies.find(g => g.playerId === 32)?.decision).toBe('SOL');
    expect(an.end).toBe(3600 + 300);
  });

  it('counts power plays, cancelling penalties taken at the same moment', () => {
    const events = [
      ev('penalty', H, 1, 100, { penaltyClassId: minor.id, pim: 2 }), // away power play
      ev('penalty', H, 1, 500, { penaltyClassId: minor.id, pim: 2 }), // coincidental with ...
      ev('penalty', A, 1, 500, { penaltyClassId: minor.id, pim: 2 }), // ... this one
      ev('penalty', A, 2, 50, { penaltyClassId: misconduct.id, pim: 10 }), // no power play
      ev('penalty', A, 3, 10, { pim: 2 }), // no length recorded: 2 minutes gives one
    ];
    const an = analyzeGame(game(), events, [], DEFAULT_SETTINGS, rules);
    expect(an.ppOpp).toEqual({ [A]: 1, [H]: 1 });
  });

  it('follows a live game on the running clock', () => {
    const now = Date.parse('2026-12-13T20:00:00Z');
    const g = game({
      status: 'live', period: 2, finalType: null, clockRemainingMs: 600_000, clockRunning: true,
      clockStartedAt: new Date(now - 60_000), homeScore: 0, awayScore: 0,
    });
    const an = analyzeGame(g, [inNet(H, 1, 0, 31)], [], DEFAULT_SETTINGS, rules, now);
    // 2nd period, 9:00 left: 20:00 + 11:00 played
    expect(an.end).toBe(1200 + 660);
    expect(an.goalies[0].toi).toBe(1860);
  });

  it('uses the league\'s number of periods', () => {
    const s = { ...DEFAULT_SETTINGS, periods: { ...DEFAULT_SETTINGS.periods, count: 2, minutes: 25 } };
    const an = analyzeGame(game({ homeScore: 1 }), [inNet(H, 1, 0, 31), goal(H, 2, 10, 10)], [], s, rules);
    expect(an.end).toBe(3000);
    expect(an.lastPeriod).toBe(2);
  });
});

describe('resultFor', () => {
  it('reads a result from either side', () => {
    const g = { homeTeamId: H, homeScore: 2, awayScore: 3, finalType: 'OT' };
    expect(resultFor(g, H)).toBe('OTL');
    expect(resultFor(g, A)).toBe('W');
    expect(resultFor({ ...g, finalType: 'REG' }, H)).toBe('L');
    expect(resultFor({ ...g, homeScore: 3 }, H)).toBe('T');
  });
});
