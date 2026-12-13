import { describe, expect, it } from 'vitest';
import { blankEvent } from '@/lib/scoring/reducer';
import { manpowerAt, penaltyBox, penaltyWindows, powerPlayNow, suggestStrength } from '@/lib/scoring/strength';
import { gameTime } from '@/lib/scoring/time';
import type { SheetEvent } from '@/lib/scoring/types';
import { A, H, rules, sheet } from './scoring-fixtures';

let nextId = 1;
const pen = (teamId: number, period: number, elapsed: number, pim: number, penaltyClassId: number | null = null): SheetEvent =>
  blankEvent(nextId++, 'penalty', teamId, period, elapsed, { pim, penaltyClassId, infraction: 'Hooking', playerId: teamId + 1 });
const goal = (teamId: number, period: number, elapsed: number, strength: SheetEvent['strength'] = 'EV'): SheetEvent =>
  blankEvent(nextId++, 'goal', teamId, period, elapsed, { strength, playerId: teamId + 2 });
const goalie = (teamId: number, period: number, elapsed: number, playerId: number | null): SheetEvent =>
  blankEvent(nextId++, 'goalie', teamId, period, elapsed, { playerId });
const withEvents = (events: SheetEvent[]) => ({ ...sheet({ status: 'live', period: 3 }), events });
const t = (period: number, elapsed: number) => gameTime(rules, period, elapsed);

describe('strength', () => {
  it('suggests a power play while the other team is short', () => {
    const s = withEvents([pen(A, 1, 300, 2)]);
    expect(suggestStrength(s, rules, H, 1, 360)).toEqual({ strength: 'PP', why: '5 on 4' });
    expect(suggestStrength(s, rules, A, 1, 360)).toEqual({ strength: 'SH', why: '4 on 5' });
    expect(suggestStrength(s, rules, H, 1, 420)).toEqual({ strength: 'EV', why: 'full strength' });
  });

  it('ends the minor when the power play scores', () => {
    const s = withEvents([pen(A, 1, 300, 2), goal(H, 1, 330, 'PP')]);
    expect(manpowerAt(A, t(1, 331), penaltyWindows(s, rules))).toBe(5);
    expect(penaltyBox(s, rules, t(1, 331))[A]).toBeUndefined();
  });

  it('cuts a double minor to its second half', () => {
    const s = withEvents([pen(A, 1, 300, 4), goal(H, 1, 360, 'PP')]);
    const w = penaltyWindows(s, rules).find(x => x.teamId === A)!;
    expect(w.cut).toBe(true);
    expect(w.end).toBe(t(1, 480));
    // a second goal in its second half ends it
    const s2 = withEvents([...s.events, goal(H, 1, 400, 'PP')]);
    expect(penaltyWindows(s2, rules).find(x => x.teamId === A)!.end).toBe(t(1, 400));
  });

  it('plays coincidental minors 4 on 4, and offsets majors', () => {
    const minors = withEvents([pen(H, 1, 300, 2), pen(A, 1, 300, 2)]);
    expect(suggestStrength(minors, rules, H, 1, 330)).toEqual({ strength: 'EV', why: '4 on 4' });
    const majors = withEvents([pen(H, 1, 300, 5), pen(A, 1, 300, 5)]);
    expect(suggestStrength(majors, rules, H, 1, 330)).toEqual({ strength: 'EV', why: 'full strength' });
    // a misconduct doesn't leave a team short
    expect(suggestStrength(withEvents([pen(A, 1, 300, 10, 4)]), rules, H, 1, 330).strength).toBe('EV');
  });

  it('suggests an empty-net goal when the other net is empty', () => {
    const s = withEvents([goalie(A, 1, 0, 230), goalie(A, 3, 1100, null)]);
    expect(suggestStrength(s, rules, H, 3, 1150).strength).toBe('EN');
    expect(suggestStrength(s, rules, H, 3, 1000).strength).toBe('EV');
  });

  it('shows the power play and the penalty clocks', () => {
    const s = withEvents([pen(A, 2, 100, 2), pen(A, 2, 160, 2)]);
    expect(powerPlayNow(s, rules, t(2, 170))).toEqual({ teamId: H, skaters: '5 on 3', left: 50 });
    const box = penaltyBox(s, rules, t(2, 170))[A];
    expect(box.map(b => b.left)).toEqual([50, 110]);
    expect(powerPlayNow(s, rules, t(2, 300))).toBeNull();
  });
});
