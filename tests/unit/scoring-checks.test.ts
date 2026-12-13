// The console's checks before puck drop and before the game is final, typing jersey numbers,
// pasting time on ice, and the commands for officials and incident reports.
import { describe, expect, it } from 'vitest';
import { finalChecks, jerseyMatch, parseToi, parseToiPaste, periodSummary, pregameChecks } from '@/lib/scoring/checks';
import { CommandSchema, withIds } from '@/lib/scoring/commands';
import { applyCommand } from '@/lib/scoring/reducer';
import { A, context, H, liveGame, play, roster, rules, sheet } from './scoring-fixtures';

const teams = [{ id: A, abbr: 'AWY' }, { id: H, abbr: 'HOM' }];
const texts = (list: { text: string }[]) => list.map(c => c.text);

describe('pregame checks', () => {
  it('is happy with full lineups, starting goalies and a crew', () => {
    const out = pregameChecks(sheet(), roster(), teams, { [H]: 131, [A]: 230 }, [], [{ name: 'Sam Ref' }]);
    expect(out.every(c => c.tone === 'ok')).toBe(true);
    expect(texts(out)).toContain('HOM: 12 skaters and 2 goalies dressed.');
  });

  it('warns about no goalie, too few skaters, no officials and suspended people', () => {
    const s = sheet();
    s.lineup = [101, 102, 103, 104, 105].map(playerId => ({ teamId: H, playerId, number: null, starter: false }));
    const out = texts(pregameChecks(s, roster(), teams, { [H]: null, [A]: 230 }, [
      { teamId: H, playerId: 141, staffId: null, who: 'First141 Last141', note: 'Game 1 of 2', why: 'Fighting' },
      { teamId: A, playerId: null, staffId: 9, who: 'Cory Coach (Coach)', note: 'Indefinite', why: 'Abuse of officials' },
    ], []));
    expect(out).toContain('HOM: no goalie dressed.');
    expect(out).toContain('HOM: only 5 skaters dressed (fewer than 6).');
    expect(out).toContain('HOM: First141 Last141 is suspended (Game 1 of 2: Fighting).');
    expect(out).toContain('AWY: Cory Coach (Coach) is suspended (Indefinite: Abuse of officials).');
    expect(out).toContain('No officials on the sheet yet.');
  });

  it('counts officials typed on the sheet', () => {
    const out = texts(pregameChecks(sheet({ officials: 'Sam Ref, Lee Lines' }), roster(), teams, { [H]: 131, [A]: 230 }, [], []));
    expect(out).not.toContain('No officials on the sheet yet.');
  });
});

describe('end-of-game checks', () => {
  it('finds goals without a scorer, missing shots and periods not played', () => {
    const s = play(liveGame(), [
      { type: 'goal.add', teamId: H, period: 1, elapsed: 100, playerId: null, addShot: true },
    ]);
    const out = texts(finalChecks(s, rules, teams));
    expect(out).toContain('1 goal has no scorer.');
    expect(out).toContain('AWY: no shots recorded.');
    expect(out).not.toContain('HOM: no shots recorded.');
    expect(out).toContain('Only 1 of 3 periods played.');
    expect(out.some(t => t.includes('no goalie recorded'))).toBe(false); // starting goalies are in at puck drop
  });

  it('is happy with a complete sheet', () => {
    const s = liveGame();
    s.game.period = 3;
    s.shots = [{ teamId: H, period: 1, shots: 5 }, { teamId: A, period: 2, shots: 4 }];
    expect(finalChecks(s, rules, teams)).toEqual([{ tone: 'ok', text: 'Scorers, goalies, shots and periods all look complete.' }]);
  });

  it('sums goals, shots and penalties by period', () => {
    const s = play(liveGame(), [
      { type: 'goal.add', teamId: H, period: 1, elapsed: 100, playerId: 101, addShot: true },
      { type: 'shots.adjust', teamId: A, period: 1, delta: 2 },
      { type: 'penalty.add', teamId: A, period: 1, elapsed: 200, playerId: 201, infraction: 'Tripping', penaltyClassId: 1, pim: 2 },
    ]);
    const sum = periodSummary(s, rules, [A, H]);
    expect(sum.periods).toEqual([1, 2, 3]);
    expect(sum.rows[1]).toMatchObject({ teamId: H, goals: [1, 0, 0], shots: [1, 0, 0], totalGoals: 1, totalShots: 1, penalties: 0 });
    expect(sum.rows[0]).toMatchObject({ teamId: A, shots: [2, 0, 0], penalties: 1, pim: 2 });
  });
});

describe('typing a jersey number', () => {
  const nums = ['1', '7', '12', '19', '30'];
  it('picks a number no other starts with at once', () => expect(jerseyMatch('7', nums)).toEqual({ pick: '7', wait: false }));
  it('waits when a longer number starts the same way', () => expect(jerseyMatch('1', nums)).toEqual({ pick: null, wait: true }));
  it('picks the second digit', () => expect(jerseyMatch('12', nums)).toEqual({ pick: '12', wait: false }));
  it('waits for a number that only starts', () => expect(jerseyMatch('3', nums)).toEqual({ pick: null, wait: true }));
  it('gives up on no match', () => expect(jerseyMatch('5', nums)).toEqual({ pick: null, wait: false }));
});

describe('time on ice', () => {
  it('reads times', () => {
    expect(parseToi('18:32')).toBe(1112);
    expect(parseToi('1:02:05')).toBe(3725);
    expect(parseToi('18')).toBe(1080);
    expect(parseToi('18.5')).toBe(1110);
    expect(parseToi('18:75')).toBeNull();
    expect(parseToi('soon')).toBeNull();
  });

  it('reads a pasted list: number then time, one per line', () => {
    const players = [{ playerId: 101, number: '1' }, { playerId: 112, number: '12' }, { playerId: 130, number: '30' }];
    const out = parseToiPaste('#1, 18:32\n12\t20:01\n30 Gagné 60:00\n99 10:00\nnonsense\n\n12 21:00', players);
    expect(out.rows).toEqual([{ playerId: 101, seconds: 1112 }, { playerId: 112, seconds: 1260 }, { playerId: 130, seconds: 3600 }]);
    expect(out.skipped).toEqual(['99 10:00', 'nonsense']);
  });
});

describe('officials and incident reports at the console', () => {
  it('keeps the officials as typed, and clears them', () => {
    const s = play(sheet(), [{ type: 'meta', officials: '  Sam Ref (referee), Lee Lines ' }]);
    expect(s.game.officials).toBe('Sam Ref (referee), Lee Lines');
    expect(play(s, [{ type: 'meta', officials: '' }]).game.officials).toBeNull();
  });

  it('checks a report but leaves the game sheet as it is', () => {
    const s = liveGame();
    const raw = { type: 'report.file', kind: 'Fighting', body: 'Dropped the gloves at centre ice.', teamId: H, playerId: 101, reporter: 'Sam Ref' };
    const cmd = CommandSchema.parse(raw);
    const res = applyCommand(s, cmd, context());
    expect(res.sheet).toBe(s);
    expect(res.sheet.game.version).toBe(s.game.version);
    expect(() => applyCommand(s, CommandSchema.parse({ ...raw, playerId: 201 }), context())).toThrow(/not on that team/);
    expect(() => applyCommand(s, CommandSchema.parse({ ...raw, teamId: 999 }), context())).toThrow(/not in this game/);
    expect(() => applyCommand(sheet(), cmd, context())).toThrow(/Start the game/);
    // a final game still takes one
    const final = liveGame();
    final.game.status = 'final';
    expect(applyCommand(final, cmd, context()).sheet).toBe(final);
  });

  it('never loses a report for its penalty: one that never reached the server is left out', () => {
    const cmd = CommandSchema.parse({ type: 'report.file', kind: 'Fighting', body: 'Dropped the gloves.', eventId: -4, reporter: 'Sam Ref' });
    expect(withIds(cmd, id => (id === -4 ? 77 : undefined))).toMatchObject({ eventId: 77 });
    expect(withIds(cmd, () => undefined)).toMatchObject({ eventId: null, kind: 'Fighting' });
  });
});
