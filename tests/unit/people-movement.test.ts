import { describe, expect, it } from 'vitest';
import { bornText, moveText, pickLabel, playerItemText, tradeProblem, tradeSides, type TradeItemShape } from '@/lib/people/movement-text';

const names: Record<number, string> = { 1: 'Aces', 2: 'Bears', 3: 'Cougars', 4: 'Dragons', 5: 'Eagles' };
const name = (id: number) => names[id];
const player = (ref: number, fromTeamId: number, toTeamId: number): TradeItemShape => ({ kind: 'player', ref, fromTeamId, toTeamId });

describe('checking a trade', () => {
  it('needs two to four teams and something in it', () => {
    expect(tradeProblem([1], [player(10, 1, 2)], name)).toBe('A trade needs at least two teams.');
    expect(tradeProblem([1, 1], [player(10, 1, 1)], name)).toBe('A trade needs at least two teams.');
    expect(tradeProblem([1, 2, 3, 4, 5], [player(10, 1, 2)], name)).toBe('A trade can have four teams at most.');
    expect(tradeProblem([1, 2], [], name)).toBe('Add at least one player, pick or other item to the trade.');
  });

  it('moves each item from one team in the trade to another', () => {
    expect(tradeProblem([1, 2], [player(10, 1, 3)], name)).toBe('Each item must go from one team in the trade to another.');
    expect(tradeProblem([1, 2], [player(10, 2, 2), player(11, 1, 2)], name)).toBe('Each item must go from one team in the trade to another.');
  });

  it('refuses the same player or pick twice, but not two other items', () => {
    expect(tradeProblem([1, 2], [player(10, 1, 2), player(10, 1, 2)], name)).toBe('The same item is in the trade twice.');
    expect(tradeProblem([1, 2], [{ kind: 'pick', ref: 7, fromTeamId: 1, toTeamId: 2 }, { kind: 'pick', ref: 7, fromTeamId: 1, toTeamId: 2 }], name))
      .toBe('The same item is in the trade twice.');
    expect(tradeProblem([1, 2], [player(10, 1, 2), { kind: 'other', ref: 'Future considerations', fromTeamId: 2, toTeamId: 1 }, { kind: 'other', ref: 'Future considerations', fromTeamId: 2, toTeamId: 1 }], name))
      .toBeNull();
  });

  it('wants every team to give or get something', () => {
    expect(tradeProblem([1, 2, 3], [player(10, 1, 2), player(11, 2, 1)], name)).toBe('The Cougars give and get nothing in this trade.');
    // a team that only gets is fine (a player for future considerations is two items; one is enough)
    expect(tradeProblem([1, 2, 3], [player(10, 1, 2), player(11, 2, 3)], name)).toBeNull();
    expect(tradeProblem([2, 1], [player(10, 1, 2)], name)).toBeNull();
  });
});

describe('trade words', () => {
  it('names a pick, with the team it came from when it changed hands', () => {
    const abbr = (id: number) => names[id].slice(0, 3).toUpperCase();
    expect(pickLabel({ draftName: 'Spring draft', round: 2, overall: 11, teamId: 1, originalTeamId: 1 }, abbr)).toBe('Spring draft: round 2, pick 11 overall');
    expect(pickLabel({ draftName: 'Spring draft', round: 2, overall: 11, teamId: 1, originalTeamId: 2 }, abbr)).toBe('Spring draft: round 2, pick 11 overall (BEA)');
  });

  it('names a player with their position', () => {
    expect(playerItemText({ position: 'LW', firstName: 'Alex', lastName: 'Roy' })).toBe('LW Alex Roy');
    expect(playerItemText({ position: null, firstName: 'Alex', lastName: 'Roy' })).toBe('Alex Roy');
  });

  it('splits a trade into what each team gets and gives', () => {
    const items = [player(10, 1, 2), player(11, 2, 3), player(12, 3, 1)];
    const sides = tradeSides([1, 2, 3], items);
    expect(sides.map(s => [s.teamId, s.gets.map(i => i.ref), s.gives.map(i => i.ref)])).toEqual([[1, [12], [10]], [2, [10], [11]], [3, [11], [12]]]);
  });
});

describe('roster moves and dates in words', () => {
  it('says what a roster move was', () => {
    expect(moveText('added')).toBe('Signed');
    expect(moveText('released')).toBe('Released');
    expect(moveText('ap')).toBe('Called up as an affiliate player');
    expect(moveText('moved', 'Ironwood Miners')).toBe('Moved from the Ironwood Miners');
    expect(moveText('moved')).toBe('Moved from another team');
    expect(moveText('loaned')).toBe('loaned');
  });

  it('writes a birth date the way people do', () => {
    expect(bornText('2010-03-14')).toBe('Mar 14, 2010');
    expect(bornText('2009-12-01')).toBe('Dec 1, 2009');
  });
});
