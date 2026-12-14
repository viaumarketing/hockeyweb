import { describe, expect, it } from 'vitest';
import { NO_LIMITS, type RosterLimits } from '@/lib/hockey/roster-rules';
import { pregameChecks } from '@/lib/scoring/checks';
import { CommandSchema } from '@/lib/scoring/commands';
import { dressedPlayers, dressedProblems, limitBroken, limitRefusal, limitText } from '@/lib/scoring/limits';
import { applyCommand, CommandError } from '@/lib/scoring/reducer';
import {
  checkLineup, DEFAULT_LOCK_MINUTES, jerseyNumber, lineupLock, lineupSettings, lineupSummary, minutesText, submissionPlan,
  type LineupDraft, type PickPlayer,
} from '@/lib/scoring/submissions';
import type { ConsoleSubmission, ReduceContext, RosterPlayer, Sheet, SheetLineupRules } from '@/lib/scoring/types';
import { A, context, H, liveGame, play, roster, rules, sheet } from './scoring-fixtures';

const limits = (over: Partial<RosterLimits>): SheetLineupRules => ({ limits: { ...NO_LIMITS, ...over }, startYear: 2026 });
const ctxWith = (lineup: SheetLineupRules, over: Partial<ReduceContext> = {}) => context(1_000_000, { rules: { ...rules, lineup }, ...over });
const run = (s: Sheet, cmd: unknown, ctx: ReduceContext) => applyCommand(s, CommandSchema.parse(cmd), ctx);
const fails = (s: Sheet, cmd: unknown, msg: string | RegExp, ctx: ReduceContext) => {
  let err: unknown;
  try {
    run(s, cmd, ctx);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CommandError);
  expect((err as Error).message).toMatch(msg);
};
const homeSkaters = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112];
const dressedCount = (s: Sheet, teamId: number) => s.lineup.filter(l => l.teamId === teamId).length;

describe('the league’s settings for team lineups', () => {
  it('reads them with safe defaults', () => {
    expect(lineupSettings(undefined)).toEqual({ teams: false, lockMinutes: DEFAULT_LOCK_MINUTES });
    expect(lineupSettings({ teams: true, lockMinutes: 45 })).toEqual({ teams: true, lockMinutes: 45 });
    expect(lineupSettings({ teams: true, lockMinutes: 0 }).lockMinutes).toBe(0);
    expect(lineupSettings({ lockMinutes: -5 }).lockMinutes).toBe(30);
    expect(lineupSettings({ lockMinutes: 5000 }).lockMinutes).toBe(30);
    expect(lineupSettings({ lockMinutes: '15' as unknown as number }).lockMinutes).toBe(15);
  });

  it('says how long before the start in plain words', () => {
    expect(minutesText(1)).toBe('1 minute');
    expect(minutesText(30)).toBe('30 minutes');
    expect(minutesText(60)).toBe('1 hour');
    expect(minutesText(90)).toBe('90 minutes');
    expect(minutesText(120)).toBe('2 hours');
  });
});

describe('when a lineup locks', () => {
  const start = 10_000_000_000;
  const game = (over: Partial<{ status: string; startsAt: number | null; dayPassed: boolean }> = {}) => ({ status: 'scheduled', startsAt: start, ...over });

  it('stays open until the lock time, then locks', () => {
    const open = lineupLock(game(), null, 30, start - 31 * 60_000);
    expect(open).toEqual({ locked: false, reason: null, lockAt: start - 30 * 60_000 });
    expect(lineupLock(game(), null, 30, start - 30 * 60_000)).toMatchObject({ locked: true, reason: 'Lineups lock 30 minutes before the game starts.' });
    expect(lineupLock(game(), null, 0, start - 1000).locked).toBe(false);
    expect(lineupLock(game(), null, 0, start).reason).toBe('Lineups lock when the game starts.');
  });

  it('locks once the game is under way or over, or the scorekeeper used the lineup', () => {
    const early = start - 5 * 3_600_000;
    expect(lineupLock(game({ status: 'live' }), null, 30, early).reason).toMatch(/has started/);
    expect(lineupLock(game({ status: 'final' }), null, 30, early).reason).toBe('This game is over.');
    expect(lineupLock(game({ status: 'cancelled' }), null, 30, early).reason).toBe('This game was cancelled.');
    expect(lineupLock(game({ status: 'postponed' }), null, 30, early).reason).toMatch(/postponed/);
    expect(lineupLock(game(), early - 1000, 30, early).reason).toMatch(/put this lineup on the game sheet/);
  });

  it('keeps a game without a start time open until its day has passed', () => {
    expect(lineupLock(game({ startsAt: null }), null, 30, start)).toEqual({ locked: false, reason: null, lockAt: null });
    expect(lineupLock(game({ startsAt: null, dayPassed: true }), null, 30, start).reason).toBe('This game’s day has passed.');
  });
});

describe('checking a team’s lineup', () => {
  const pick = (playerId: number, position: string, extra: Partial<PickPlayer> = {}): PickPlayer => ({
    playerId, firstName: `First${playerId}`, lastName: `Last${playerId}`, position, number: String(playerId % 100), status: 'active', suspended: false, ...extra,
  });
  const team: PickPlayer[] = [
    pick(101, 'F'), pick(102, 'F'), pick(103, 'D'), pick(130, 'G'), pick(131, 'G'),
    pick(140, 'F', { status: 'released' }), pick(141, 'F', { suspended: true }), pick(150, 'F', { status: 'ap' }),
  ];
  const draft = (over: Partial<LineupDraft> = {}): LineupDraft => ({
    players: [101, 102, 103, 130].map(playerId => ({ playerId, number: null, letter: null })), starterId: 130, note: null, ...over,
  });
  const none = limits({});

  it('accepts a good lineup, with the numbers, letters and starting goalie', () => {
    const c = checkLineup(draft({
      players: [
        { playerId: 101, number: '#9', letter: 'C' }, { playerId: 102, number: '12', letter: 'A' }, { playerId: 103, number: null, letter: 'A' },
        { playerId: 130, number: '30', letter: null }, { playerId: 131, number: '31', letter: null }, { playerId: 150, number: '50', letter: null },
      ],
      starterId: 131,
      note: '  Dark jerseys.  ',
    }), team, none);
    expect(c.errors).toEqual([]);
    expect(c.problems).toEqual([]);
    expect(c.note).toBe('Dark jerseys.');
    expect(c.players).toEqual([
      { playerId: 101, number: '9', starter: false, letter: 'C' },
      { playerId: 102, number: '12', starter: false, letter: 'A' },
      { playerId: 103, number: null, starter: false, letter: 'A' },
      { playerId: 130, number: '30', starter: false, letter: null },
      { playerId: 131, number: '31', starter: true, letter: null },
      { playerId: 150, number: '50', starter: false, letter: null },
    ]);
  });

  it('refuses players who can’t dress, and numbers worn twice', () => {
    const c = checkLineup(draft({
      players: [
        { playerId: 101, number: '9', letter: null }, { playerId: 102, number: '9', letter: null }, { playerId: 103, number: 'A1', letter: null },
        { playerId: 140, number: null, letter: null }, { playerId: 141, number: null, letter: null }, { playerId: 999, number: null, letter: null },
        { playerId: 130, number: null, letter: null },
      ],
    }), team, none);
    expect(c.errors).toEqual(expect.arrayContaining([
      'First140 Last140 is no longer on the team’s roster.',
      'First141 Last141 is serving a suspension in this game.',
      'A player in this lineup is no longer on the team’s roster. Reload the page.',
      'First103 Last103: a jersey number is one to three digits.',
      '#9 is on First101 Last101 and First102 Last102: each player wears a different number.',
    ]));
    expect(checkLineup(draft({ players: [], starterId: null }), team, none).errors).toEqual(['Choose the players who dress for this game.']);
  });

  it('needs a starting goalie among the goalies, one captain and two alternates', () => {
    expect(checkLineup(draft({ starterId: null }), team, none).errors).toEqual(['Choose the starting goalie.']);
    expect(checkLineup(draft({ starterId: 131 }), team, none).errors).toEqual(['The starting goalie has to be one of the goalies who dress.']);
    expect(checkLineup(draft({ starterId: 101 }), team, none).errors).toEqual(['The starting goalie has to be one of the goalies who dress.']);
    // no goalie dressed: no starter needed
    expect(checkLineup(draft({ players: [{ playerId: 101, number: null, letter: null }], starterId: null }), team, none).errors).toEqual([]);
    const letters = (l: ('C' | 'A' | null)[]) => draft({ players: [101, 102, 103, 150].map((playerId, i) => ({ playerId, number: null, letter: l[i] })).concat({ playerId: 130, number: null, letter: null }) });
    expect(checkLineup(letters(['C', 'C', null, null]), team, none).errors).toEqual(['Only one player wears the C.']);
    expect(checkLineup(letters(['C', 'A', 'A', 'A']), team, none).errors).toEqual(['A team has two alternates with a captain, or three without one.']);
    expect(checkLineup(letters(['A', 'A', 'A', null]), team, none).errors).toEqual([]);
    expect(checkLineup(draft({ note: 'x'.repeat(501) }), team, none).errors).toEqual(['Keep the note to 500 characters.']);
  });

  it('checks the league’s limits: a warning, or refused when the league blocks', () => {
    const warn = checkLineup(draft(), team, limits({ maxDressedSkaters: 2 }));
    expect(warn.errors).toEqual([]);
    expect(warn.problems).toEqual([expect.objectContaining({ kind: 'dressedSkaters', count: 3, limit: 2 })]);
    const block = checkLineup(draft(), team, limits({ maxDressedSkaters: 2, enforce: 'block' }));
    expect(block.errors).toEqual(['At most 2 skaters can dress for a game in this league: this lineup has 3.']);
  });

  it('reads jersey numbers as typed', () => {
    expect(jerseyNumber('#9')).toBe('9');
    expect(jerseyNumber(' 12 ')).toBe('12');
    expect(jerseyNumber('')).toBeNull();
    expect(jerseyNumber(null)).toBeNull();
    expect(jerseyNumber('A1')).toBe(false);
    expect(jerseyNumber('1234')).toBe(false);
  });
});

describe('the roster limits in words', () => {
  const p = (kind: 'dressedSkaters' | 'overage' | 'imports', limit: number) => ({ kind, count: limit + 1, limit, message: 'x', playerIds: [] });
  it('says what the limit is and how to make room', () => {
    expect(limitText(p('dressedSkaters', 18))).toBe('At most 18 skaters can dress for a game in this league');
    expect(limitText(p('imports', 1))).toBe('At most 1 import player can dress for a game in this league');
    expect(limitText(p('imports', 0))).toBe('No import players can dress for a game in this league');
    expect(limitRefusal(p('overage', 2))).toBe('At most 2 overage players can dress for a game in this league. Take an overage player out of the lineup first.');
    expect(limitRefusal(p('dressedSkaters', 18))).toBe('At most 18 skaters can dress for a game in this league. Take a skater out of the lineup first.');
    expect(limitRefusal(p('imports', 0))).toBe('No import players can dress for a game in this league.');
  });

  it('only counts a change that goes over a limit, or further over', () => {
    const r = limits({ maxDressedSkaters: 2 });
    const sk = (n: number) => Array.from({ length: n }, (_, i) => ({ playerId: i + 1, position: 'F' }));
    expect(limitBroken(r, sk(2), sk(3))).toMatchObject({ kind: 'dressedSkaters', count: 3 });
    expect(limitBroken(r, sk(4), sk(3))).toBeNull();
    expect(limitBroken(r, sk(3), sk(3))).toBeNull();
    expect(limitBroken(undefined, sk(2), sk(30))).toBeNull();
    expect(dressedProblems(undefined, sk(30))).toEqual([]);
    // the players dressed, as the limits count them
    const ros = roster().map(x => (x.playerId === 101 ? { ...x, isImport: true, birthdate: '2004-03-01' } : x));
    expect(dressedPlayers([{ teamId: H, playerId: 101 }, { teamId: A, playerId: 201 }], ros, H))
      .toEqual([{ playerId: 101, position: 'F', birthdate: '2004-03-01', isImport: true }]);
  });
});

describe('the console against the roster limits', () => {
  it('dresses everyone at puck drop, then refuses one more skater when the league blocks', () => {
    const ctx = ctxWith(limits({ maxDressedSkaters: 12, enforce: 'block' }));
    const s = liveGame(ctx);
    expect(dressedCount(s, H)).toBe(14);
    fails(s, { type: 'lineup.add', teamId: H, playerId: 140 }, 'At most 12 skaters can dress for a game in this league. Take a skater out of the lineup first.', ctx);
    // a warning only: dressed, and the pregame checks say so
    const warn = ctxWith(limits({ maxDressedSkaters: 12 }));
    const w = run(liveGame(warn), { type: 'lineup.add', teamId: H, playerId: 140 }, warn).sheet;
    expect(dressedCount(w, H)).toBe(15);
  });

  it('never stops puck drop, and lets a lineup over a limit come down', () => {
    const ctx = ctxWith(limits({ maxDressedSkaters: 10, enforce: 'block' }));
    const s = liveGame(ctx);
    expect(s.game.status).toBe('live');
    expect(s.lineup.filter(l => l.teamId === H && homeSkaters.includes(l.playerId))).toHaveLength(12);
    // one out: still over, but fewer
    const fewer = run(s, { type: 'lineup.set', teamId: H, players: [...homeSkaters.slice(0, 11), 130, 131].map(playerId => ({ playerId, number: null })) }, ctx).sheet;
    expect(dressedCount(fewer, H)).toBe(13);
    fails(fewer, { type: 'lineup.add', teamId: H, playerId: 112 }, /At most 10 skaters/, ctx);
    // before puck drop, a lineup set further over the limit than the usual one is refused
    fails(sheet(), { type: 'lineup.set', teamId: H, players: [...homeSkaters, 140].map(playerId => ({ playerId, number: null })) }, /At most 10 skaters/, ctx);
  });

  it('refuses a second goalie beyond the goalie limit, wherever he comes from', () => {
    const ctx = ctxWith(limits({ maxDressedGoalies: 1, enforce: 'block' }));
    const s = run(sheet(), { type: 'lineup.set', teamId: H, players: [...homeSkaters, 131].map(playerId => ({ playerId, number: null })), starterId: 131 }, ctx).sheet;
    expect(s.lineup.find(l => l.playerId === 131)?.starter).toBe(true);
    fails(s, { type: 'lineup.starter', teamId: H, playerId: 130 }, 'At most 1 goalie can dress for a game in this league. Take a goalie out of the lineup first.', ctx);
    const live = play(s, [{ type: 'game.start' }], ctx);
    fails(live, { type: 'goalie.set', teamId: H, period: 1, elapsed: 300, playerId: 130 }, /At most 1 goalie/, ctx);
  });

  it('counts import and overage players dressed', () => {
    const ros: RosterPlayer[] = roster().map(x => (
      x.playerId === 101 || x.playerId === 102 ? { ...x, isImport: true } : x.playerId === 103 ? { ...x, birthdate: '2004-06-01' } : x));
    const ctx = ctxWith(limits({ maxImports: 1, overageAge: 21, maxOverage: 0, enforce: 'block' }), { roster: ros });
    const s = liveGame(ctx);
    const checks = pregameChecks(s, ros, [{ id: A, abbr: 'AWY' }, { id: H, abbr: 'HOM' }], { [H]: 131, [A]: 230 }, [], [{ name: 'Rita Ref' }], { lineup: ctx.rules.lineup });
    expect(checks.map(c => c.text)).toEqual(expect.arrayContaining([
      'HOM: 2 import players dressed: the limit is 1.',
      'HOM: 1 overage player dressed: the limit is 0.',
    ]));
    expect(checks.some(c => c.tone === 'ok' && c.text.startsWith('HOM'))).toBe(false);
    expect(checks.some(c => c.tone === 'ok' && c.text.startsWith('AWY'))).toBe(true);
  });
});

describe('putting a team’s lineup on the game sheet', () => {
  const ctx = context();

  it('sets the starting goalie with the lineup, before and after puck drop', () => {
    const players = [...homeSkaters, 130, 131].map(playerId => ({ playerId, number: null }));
    const s = run(sheet(), { type: 'lineup.set', teamId: H, players, starterId: 130, submitted: 1_765_000_000_000 }, ctx).sheet;
    expect(s.lineup.filter(l => l.starter).map(l => l.playerId)).toEqual([130]);
    fails(sheet(), { type: 'lineup.set', teamId: H, players: players.slice(0, 12), starterId: 130 }, 'The starting goalie has to be in the lineup', ctx);
    // live: the goalie in net at the opening face-off changes too
    const live = run(liveGame(ctx), { type: 'lineup.set', teamId: H, players, starterId: 130 }, ctx).sheet;
    expect(live.events.find(e => e.type === 'goalie' && e.teamId === H && e.period === 1 && e.elapsed === 0)?.playerId).toBe(130);
    // left out: the starter stays
    const kept = run(s, { type: 'lineup.set', teamId: H, players }, ctx).sheet;
    expect(kept.lineup.find(l => l.playerId === 130)?.starter).toBe(true);
  });

  it('plans "Use this lineup": the numbers sent, less anyone who can’t dress now', () => {
    const ros = roster().map(x => (x.playerId === 112 ? { ...x, status: 'ap' } : x));
    const sub = {
      teamId: H,
      players: [
        { playerId: 101, number: '19', starter: false, letter: 'C' as const },
        { playerId: 102, number: null, starter: false, letter: null },
        { playerId: 141, number: '41', starter: false, letter: null }, // suspended
        { playerId: 201, number: '1', starter: false, letter: null }, // dressed for the other team
        { playerId: 999, number: '99', starter: false, letter: null }, // gone from the roster
        { playerId: 112, number: 'x', starter: false, letter: null },
        { playerId: 130, number: '30', starter: true, letter: null },
        { playerId: 101, number: '7', starter: false, letter: null }, // twice: the first counts
      ],
    };
    const plan = submissionPlan(sub, ros, [{ teamId: A, playerId: 201, number: '1', starter: false }], { games: { 112: 5 }, limit: 5 });
    expect(plan.players).toEqual([{ playerId: 101, number: '19' }, { playerId: 102, number: '2' }, { playerId: 112, number: '12' }, { playerId: 130, number: '30' }]);
    expect(plan.starterId).toBe(130);
    expect(plan.skipped).toEqual([
      { playerId: 141, reason: 'is serving a suspension in this game' },
      { playerId: 201, reason: 'is dressed for the other team' },
      { playerId: 999, reason: 'is no longer on the team’s roster' },
    ]);
    expect(plan.apOver).toEqual([112]);
    expect(lineupSummary(plan.players, ros)).toBe('3 skaters · 1 goalie');
    // the plan goes through the console's own command
    const s = run(sheet(), { type: 'lineup.set', teamId: H, players: plan.players, starterId: plan.starterId, submitted: 1_765_000_000_000 }, ctx).sheet;
    expect(s.lineup.map(l => [l.playerId, l.number, l.starter])).toEqual([[101, '19', false], [102, '2', false], [112, '12', false], [130, '30', true]]);
  });

  it('tells the scorekeeper about a lineup the team sent and not used yet', () => {
    const sent: ConsoleSubmission = { teamId: H, players: [], note: null, by: 'Pat Manager', at: 1, appliedAt: null, appliedBy: null };
    const teams = [{ id: A, abbr: 'AWY' }, { id: H, abbr: 'HOM' }];
    const checks = pregameChecks(sheet(), roster(), teams, { [H]: 131, [A]: 230 }, [], [{ name: 'Rita Ref' }], { submissions: [sent] });
    expect(checks.map(c => c.text)).toContain('HOM sent its lineup (Pat Manager). Look at it in the lineup below.');
    expect(checks.some(c => c.tone === 'ok' && c.text.startsWith('HOM'))).toBe(false);
    const used = pregameChecks(sheet(), roster(), teams, { [H]: 131, [A]: 230 }, [], [{ name: 'Rita Ref' }], { submissions: [{ ...sent, appliedAt: 2, appliedBy: 'Sam' }] });
    expect(used.every(c => !c.text.includes('sent its lineup'))).toBe(true);
    expect(used.some(c => c.tone === 'ok' && c.text.startsWith('HOM'))).toBe(true);
  });
});
