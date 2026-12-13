import { describe, expect, it } from 'vitest';
import { applyRules, cleanTiebreakers } from '@/lib/people/rules';
import { DEFAULT_TIEBREAKERS } from '@/lib/hockey/settings';
import type { LeagueSettings } from '@/db/schema/types';

describe('applyRules', () => {
  it('keeps only what differs from the defaults', () => {
    const out = applyRules({}, { points: { win: 3, otl: 1, sol: 1, tie: 1 }, reviewMinutes: 20, apGameLimit: 5 });
    expect(out).toEqual({ points: { win: 3 }, apGameLimit: 5 });
  });

  it('leaves the settings it doesn’t manage alone', () => {
    const current = { video: { access: 'free' }, points: { win: 3 } } as LeagueSettings;
    const out = applyRules(current, { points: { win: 2, otl: 1, sol: 1, tie: 1 } });
    expect(out).toEqual({ video: { access: 'free' } });
  });

  it('merges a partial patch into what is stored', () => {
    const current = { periods: { count: 2, minutes: 25 } } as LeagueSettings;
    const out = applyRules(current, { periods: { minutes: 20 } as never });
    expect(out).toEqual({ periods: { count: 2 } });
  });

  it('drops the standings order when it is the default one', () => {
    expect(applyRules({ tiebreakers: ['pts', 'w'] } as LeagueSettings, { tiebreakers: [...DEFAULT_TIEBREAKERS] })).toEqual({});
    expect(applyRules({}, { tiebreakers: ['pts', 'h2h', 'w'] })).toEqual({ tiebreakers: ['pts', 'h2h', 'w'] });
    expect(applyRules({ tiebreakers: ['pts', 'w'] } as LeagueSettings, { tiebreakers: [] })).toEqual({});
  });

  it('a scalar set back to its default is removed', () => {
    expect(applyRules({ reviewMinutes: 25 } as LeagueSettings, { reviewMinutes: 20 })).toEqual({});
    expect(applyRules({ apGameLimit: 5 } as LeagueSettings, { apGameLimit: null })).toEqual({});
    expect(applyRules({}, { defaultGameTime: '19:00' })).toEqual({ defaultGameTime: '19:00' });
  });
});

describe('cleanTiebreakers', () => {
  it('keeps known keys once, in order', () => {
    expect(cleanTiebreakers(['pts', ' w ', 'pts', 'nonsense', null, 'h2h'])).toEqual(['pts', 'w', 'h2h']);
  });
});
