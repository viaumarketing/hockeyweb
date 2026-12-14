// Automatic suspensions, the pure part: which rules a penalty matches, where it falls in the
// player's season, what the count brings, which rule wins, each rule in a sentence; and a
// suspension waiting for the office (status pending) covering nothing.
import { describe, expect, it } from 'vitest';
import { computeSuspension, STATE_LABEL, type ScheduleGame, type SuspensionRow } from '@/lib/people/suspensions';
import {
  nthMatching, ordinal, penaltyOrder, pickRule, ruleMatches, ruleOutcome, ruleSentence, ruleWhat, type PenaltyFacts, type SuspensionRuleLike,
} from '@/lib/people/suspension-rules';

const MAJOR = 3, MATCH = 6, MINOR = 1;

const rule = (over: Partial<SuspensionRuleLike> = {}): SuspensionRuleLike => ({
  id: 1, name: 'Fighting majors', penaltyClassId: MAJOR, infraction: 'Fighting', count: 3, kind: 'games', games: 1, stepUp: 1, review: false, sortOrder: 1, ...over,
});

let nextId = 1;
const pen = (over: Partial<PenaltyFacts> = {}): PenaltyFacts => ({
  id: nextId++, playerId: 10, penaltyClassId: MAJOR, infraction: 'Fighting', gameId: 1, date: '2026-10-01', time: '19:00', period: 1, elapsed: 300, ...over,
});

describe('which penalties a rule counts', () => {
  it('matches the length and the infraction (any case and spacing) when the rule gives both', () => {
    const r = rule();
    expect(ruleMatches(r, { penaltyClassId: MAJOR, infraction: 'fighting' })).toBe(true);
    expect(ruleMatches(r, { penaltyClassId: MAJOR, infraction: '  Fighting ' })).toBe(true);
    expect(ruleMatches(r, { penaltyClassId: MINOR, infraction: 'Fighting' })).toBe(false);
    expect(ruleMatches(r, { penaltyClassId: MAJOR, infraction: 'Roughing' })).toBe(false);
  });

  it('matches the length alone or the infraction alone, and never a rule that counts nothing', () => {
    expect(ruleMatches(rule({ infraction: null }), { penaltyClassId: MAJOR, infraction: 'Spearing' })).toBe(true);
    expect(ruleMatches(rule({ penaltyClassId: null }), { penaltyClassId: MINOR, infraction: 'Fighting' })).toBe(true);
    expect(ruleMatches(rule({ penaltyClassId: null, infraction: ' ' }), { penaltyClassId: MAJOR, infraction: 'Fighting' })).toBe(false);
  });

  it('orders the season by game day, puck drop, game, then period and time', () => {
    const a = pen({ date: '2026-10-02', time: '19:00', gameId: 5, period: 1, elapsed: 100 });
    const b = pen({ date: '2026-10-02', time: '19:00', gameId: 5, period: 2, elapsed: 50 });
    const c = pen({ date: '2026-10-01', time: '21:00', gameId: 9, period: 3, elapsed: 1000 });
    expect([a, b, c].sort(penaltyOrder).map(p => p.id)).toEqual([c.id, a.id, b.id]);
  });

  it('counts only the player’s own matching penalties of the season', () => {
    const r = rule();
    const season = [
      pen({ date: '2026-10-01' }),
      pen({ date: '2026-10-03', playerId: 11 }),
      pen({ date: '2026-10-05', infraction: 'Roughing' }),
      pen({ date: '2026-10-08' }),
    ];
    const third = pen({ date: '2026-10-12' });
    expect(nthMatching(r, third, [...season, third])).toBe(3);
    // not in the season list yet (the game was just made final): counted all the same
    expect(nthMatching(r, third, season)).toBe(3);
    expect(nthMatching(r, season[0], season)).toBe(1);
    expect(nthMatching(r, pen({ infraction: 'Roughing' }), season)).toBe(0);
    expect(nthMatching(r, pen({ playerId: null }), season)).toBe(0);
  });
});

describe('what a rule gives', () => {
  it('gives nothing short of the count, then the games plus the step for each one after', () => {
    const r = rule();
    expect(ruleOutcome(r, 2)).toBeNull();
    expect(ruleOutcome(r, 3)).toEqual({ kind: 'games', games: 1 });
    expect(ruleOutcome(r, 4)).toEqual({ kind: 'games', games: 2 });
    expect(ruleOutcome(r, 6)).toEqual({ kind: 'games', games: 4 });
    expect(ruleOutcome(rule({ stepUp: 0, games: 2 }), 9)).toEqual({ kind: 'games', games: 2 });
    expect(ruleOutcome(rule({ count: 1, games: 50, stepUp: 20 }), 5)).toEqual({ kind: 'games', games: 99 });
    expect(ruleOutcome(rule({ kind: 'indefinite', count: 1 }), 1)).toEqual({ kind: 'indefinite', games: null });
  });

  it('applies only the rule giving the most games, the one listed first when level', () => {
    const fighting = rule();
    const majors = rule({ id: 2, name: 'Majors', infraction: null, count: 4, games: 3, stepUp: 0, sortOrder: 2 });
    const season = [pen({ date: '2026-10-01' }), pen({ date: '2026-10-02' }), pen({ date: '2026-10-03' })];
    const fourth = pen({ date: '2026-10-04' });
    expect(pickRule(season[2], [fighting, majors], season)).toMatchObject({ rule: { id: 1 }, n: 3, kind: 'games', games: 1 });
    // the 4th: fighting majors give 2, majors give 3
    expect(pickRule(fourth, [fighting, majors], [...season, fourth])).toMatchObject({ rule: { id: 2 }, n: 4, games: 3 });
    // level: the rule listed first
    const level = rule({ id: 3, name: 'Also majors', infraction: null, count: 4, games: 2, stepUp: 0, sortOrder: 0 });
    expect(pickRule(fourth, [fighting, level], [...season, fourth])?.rule.id).toBe(3);
    // until the office ends it beats any number of games
    const match = rule({ id: 4, name: 'Majors forever', infraction: null, count: 1, kind: 'indefinite', sortOrder: 9 });
    expect(pickRule(fourth, [fighting, majors, match], [...season, fourth])).toMatchObject({ rule: { id: 4 }, kind: 'indefinite', games: null });
    expect(pickRule(pen({ penaltyClassId: MINOR, infraction: 'Tripping' }), [fighting, majors, match], season)).toBeNull();
  });
});

describe('a rule in words', () => {
  it('says ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });

  it('names what it counts', () => {
    expect(ruleWhat(rule(), 'Major')).toBe('fighting major');
    expect(ruleWhat(rule({ infraction: 'Abuse of Officials' }), 'Game misconduct')).toBe('game misconduct for abuse of officials');
    expect(ruleWhat(rule({ infraction: null }), 'Match penalty')).toBe('match penalty');
    expect(ruleWhat(rule({ penaltyClassId: null, infraction: 'Spearing' }), null)).toBe('spearing penalty');
    expect(ruleWhat(rule({ penaltyClassId: null, infraction: 'Game Misconduct' }), null)).toBe('game misconduct');
  });

  it('explains each rule in a plain sentence', () => {
    expect(ruleSentence(rule(), 'Major')).toBe('A 3rd fighting major in a season: 1 game, one more for each after it');
    expect(ruleSentence(rule({ penaltyClassId: MATCH, infraction: null, count: 1, kind: 'indefinite' }), 'Match penalty')).toBe('A match penalty: until the office ends it');
    expect(ruleSentence(rule({ count: 1, games: 2, stepUp: 1 }), 'Major')).toBe('A fighting major: 2 games, one more for each one after it in a season');
    expect(ruleSentence(rule({ count: 1, games: 1, stepUp: 0, infraction: null }), 'Game misconduct')).toBe('A game misconduct: 1 game');
    expect(ruleSentence(rule({ count: 8, games: 2, stepUp: 0 }), 'Major')).toBe('An 8th fighting major in a season: 2 games, the same for each after it');
    expect(ruleSentence(rule({ count: 11, stepUp: 2 }), 'Major')).toBe('An 11th fighting major in a season: 1 game, two more for each after it');
    expect(ruleSentence(rule({ penaltyClassId: null, infraction: 'Instigator', count: 2, kind: 'indefinite' }), null)).toBe('A 2nd instigator penalty in a season: until the office ends it');
  });
});

describe('a suspension waiting for the office', () => {
  const row = (over: Partial<SuspensionRow> = {}): SuspensionRow => ({
    id: 1, teamId: 1, playerId: 10, staffId: null, personType: 'player', personName: 'Alex Roy', personRole: null, gameId: 100, eventId: 5,
    infraction: 'Match penalty', kind: 'indefinite', games: null, startDate: '2026-01-11', endDate: null, servedAdjust: 0, status: 'pending',
    endedAt: null, endNote: null, public: false, seasonId: 1, notes: 'Automatic: Match penalties', createdAt: new Date('2026-01-10T23:00:00Z'), ruleId: 2, ...over,
  });
  const games = new Map<number, ScheduleGame[]>([[1, [
    { id: 100, date: '2026-01-10', time: '19:30', status: 'final' },
    { id: 101, date: '2026-01-12', time: '19:30', status: 'final' },
    { id: 102, date: '2026-01-15', time: '19:30', status: 'scheduled' },
  ]]]);

  it('covers no game and isn’t current: the player may play until the office confirms it', () => {
    const s = computeSuspension(row(), games, [], '2026-01-13', 'America/Toronto');
    expect(s.state).toBe('pending');
    expect(STATE_LABEL[s.state]).toBe('To confirm');
    expect(s.covered).toEqual([]);
    expect(s.current).toBe(false);
    expect(s.carriesOver).toBe(false);
    expect(s.progressText).toBe('Waiting for the office to confirm it');
    // a number of games, too
    const g = computeSuspension(row({ kind: 'games', games: 2 }), games, [], '2026-01-13', 'America/Toronto');
    expect(g).toMatchObject({ state: 'pending', current: false, served: 0, covered: [] });
  });

  it('covers its games once confirmed', () => {
    const s = computeSuspension(row({ status: 'active', public: true, startDate: '2026-01-13' }), games, [], '2026-01-13', 'America/Toronto');
    expect(s.state).toBe('active');
    expect(s.covered.map(c => c.id)).toEqual([102]);
  });
});
