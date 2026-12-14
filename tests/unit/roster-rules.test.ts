import { describe, expect, it } from 'vitest';
import {
  hasRosterLimits, isOverage, lineupProblems, NO_LIMITS, problemsIfAdded, resolveRosterLimits, rosterProblems, seasonStartYear,
} from '@/lib/hockey/roster-rules';

const p = (playerId: number, position = 'C', extra: Record<string, unknown> = {}) => ({ playerId, position, birthdate: '2008-04-01', ...extra });

describe('roster rules', () => {
  it('resolves limits, ignoring junk', () => {
    expect(resolveRosterLimits(undefined)).toEqual(NO_LIMITS);
    const l = resolveRosterLimits({ maxPlayers: 25, maxOverage: 3, overageAge: 20, maxImports: -1 as never, enforce: 'block' });
    expect(l).toMatchObject({ maxPlayers: 25, maxOverage: 3, overageAge: 20, maxImports: null, enforce: 'block' });
    expect(hasRosterLimits(NO_LIMITS)).toBe(false);
    expect(hasRosterLimits(l)).toBe(true);
    // an overage limit needs the age
    expect(hasRosterLimits(resolveRosterLimits({ maxOverage: 3 }))).toBe(false);
  });

  it('knows the season year and who is overage', () => {
    expect(seasonStartYear({ startDate: '2026-09-15' })).toBe(2026);
    expect(seasonStartYear({ name: '2025-26' })).toBe(2025);
    expect(isOverage('2006-12-31', 2026, 20)).toBe(true);
    expect(isOverage('2007-01-01', 2026, 20)).toBe(false);
    expect(isOverage(null, 2026, 20)).toBe(false);
    expect(isOverage('2000-01-01', 2026, null)).toBe(false);
  });

  it('finds what a roster is over, counting only players on it', () => {
    const limits = resolveRosterLimits({ maxPlayers: 3, maxGoalies: 1, maxOverage: 1, overageAge: 20, maxImports: 0 });
    const roster = [
      p(1), p(2, 'G'), p(3, 'G'), p(4, 'D', { birthdate: '2005-01-01' }), p(5, 'D', { birthdate: '2006-02-02', isImport: true }),
      p(6, 'C', { status: 'ap' }), p(7, 'C', { status: 'released', birthdate: '2004-01-01' }),
    ];
    const out = rosterProblems(roster, limits, 2026);
    expect(out.map(x => [x.kind, x.count, x.limit])).toEqual([['players', 5, 3], ['goalies', 2, 1], ['overage', 2, 1], ['imports', 1, 0]]);
    expect(out[0].message).toBe('5 players on the roster: the limit is 3');
    expect(out.find(x => x.kind === 'overage')!.playerIds).toEqual([4, 5]);
  });

  it('tells what adding a player would break', () => {
    const limits = resolveRosterLimits({ maxPlayers: 2, maxOverage: 1, overageAge: 20 });
    const roster = [p(1), p(2, 'D', { birthdate: '2005-05-05' })];
    expect(problemsIfAdded(roster, p(3), limits, 2026).map(x => x.kind)).toEqual(['players']);
    expect(problemsIfAdded(roster, p(3, 'C', { birthdate: '2004-01-01' }), limits, 2026).map(x => x.kind)).toEqual(['players', 'overage']);
    // already on it: nothing new
    expect(problemsIfAdded(roster, p(1), limits, 2026)).toEqual([]);
  });

  it('checks a dressed lineup', () => {
    const limits = resolveRosterLimits({ maxDressedSkaters: 2, maxDressedGoalies: 1, maxImports: 1 });
    const dressed = [p(1), p(2), p(3, 'D', { isImport: true }), p(4, 'G', { isImport: true })];
    const out = lineupProblems(dressed, limits, 2026);
    expect(out.map(x => x.message)).toEqual(['3 skaters dressed: the limit is 2', '2 import players dressed: the limit is 1']);
    expect(lineupProblems(dressed, NO_LIMITS, 2026)).toEqual([]);
  });
});
