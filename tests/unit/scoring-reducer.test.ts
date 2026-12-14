import { describe, expect, it } from 'vitest';
import { CommandSchema, RequestSchema, withIds } from '@/lib/scoring/commands';
import { applyCommand, blankStatRow, CommandError, linkedExtras, resolvePenalty, shootoutTally, suggestFinalType } from '@/lib/scoring/reducer';
import { clockFace, parseClock, periodName } from '@/lib/scoring/time';
import type { Sheet } from '@/lib/scoring/types';
import { A, context, H, liveGame, play, rules, sheet } from './scoring-fixtures';

const run = (s: Sheet, cmd: unknown, ctx = context()) => applyCommand(s, CommandSchema.parse(cmd), ctx);
const fails = (s: Sheet, cmd: unknown, msg: RegExp, ctx = context()) => {
  let err: unknown;
  try {
    run(s, cmd, ctx);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CommandError);
  expect((err as Error).message).toMatch(msg);
};
const goal = (teamId: number, period: number, elapsed: number, extra: Record<string, unknown> = {}) => ({ type: 'goal.add', teamId, period, elapsed, ...extra });

describe('starting a game', () => {
  it('goes live with lineups and starting goalies', () => {
    const r = run(sheet(), { type: 'game.start' });
    const g = r.sheet.game;
    expect(g.status).toBe('live');
    expect(g.period).toBe(1);
    expect(g.clockRemainingMs).toBe(20 * 60_000);
    expect(g.clockRunning).toBe(false);
    expect(g.version).toBe(1);
    expect(r.effects).toEqual([{ kind: 'start' }]);
    // active players only: not the injured one, not the suspended one
    const home = r.sheet.lineup.filter(l => l.teamId === H).map(l => l.playerId);
    expect(home).toHaveLength(14);
    expect(home).not.toContain(140);
    expect(home).not.toContain(141);
    expect(r.sheet.lineup.filter(l => l.teamId === A)).toHaveLength(13);
    // the usual starters, in net at 0:00 of the 1st
    const goalies = r.sheet.events.filter(e => e.type === 'goalie');
    expect(goalies.map(e => [e.teamId, e.playerId, e.period, e.elapsed])).toEqual([[H, 131, 1, 0], [A, 230, 1, 0]]);
    expect(r.sheet.lineup.find(l => l.playerId === 131)?.starter).toBe(true);
  });

  it('starts the goalie picked before puck drop', () => {
    const s = play(sheet(), [{ type: 'lineup.starter', teamId: H, playerId: 130 }, { type: 'game.start' }]);
    expect(s.events.find(e => e.type === 'goalie' && e.teamId === H)?.playerId).toBe(130);
  });

  it('is a no-op when another device started it first', () => {
    const s = liveGame();
    const r = run(s, { type: 'game.start' });
    expect(r.sheet.events).toHaveLength(2);
    expect(r.effects).toEqual([]);
  });

  it('takes no events before puck drop', () => {
    fails(sheet(), goal(H, 1, 30), /Start the game first/);
    fails(sheet(), { type: 'clock', action: 'start' }, /Start the game first/);
  });
});

describe('goals', () => {
  it('scores, counts the shot and keeps the on-ice players', () => {
    const r = run(liveGame(), goal(H, 1, 125, { playerId: 101, assist1Id: 102, assist2Id: 103, onIceFor: [104, 109], onIceAgainst: [201, 202, 209] }));
    const s = r.sheet;
    expect([s.game.homeScore, s.game.awayScore]).toEqual([1, 0]);
    expect(s.shots).toEqual([{ teamId: H, period: 1, shots: 1 }]);
    expect(r.change).toBe('score');
    expect(r.effects[0].kind).toBe('goal');
    expect(r.createdId).toBeLessThan(0);
    const forIds = s.onIce.filter(o => o.teamId === H).map(o => o.playerId).sort();
    expect(forIds).toEqual([101, 102, 103, 104, 109]);
    expect(s.onIce.filter(o => o.teamId === A)).toHaveLength(3);
  });

  it('checks the players and the time', () => {
    const s = liveGame();
    fails(s, goal(H, 1, 60, { playerId: 201 }), /not on that team/);
    fails(s, goal(H, 1, 60, { playerId: 101, assist1Id: 101 }), /scorer cannot also get an assist/);
    fails(s, goal(H, 1, 60, { playerId: 101, assist1Id: 102, assist2Id: 102 }), /two different players/);
    fails(s, goal(H, 2, 60, { playerId: 101 }), /hasn't reached that period/);
    fails(s, goal(H, 1, 1201, { playerId: 101 }), /20 minutes long/);
    fails(s, goal(99, 1, 60), /not in this game/);
  });

  it('moves a lone second assist up', () => {
    const s = run(liveGame(), goal(H, 1, 60, { playerId: 101, assist2Id: 105 })).sheet;
    expect(s.events.at(-1)).toMatchObject({ assist1Id: 105, assist2Id: null });
  });

  it('is edited and deleted with the score kept right', () => {
    let s = play(liveGame(), [goal(H, 1, 60, { playerId: 101, onIceFor: [102], onIceAgainst: [201] }), goal(A, 1, 90, { playerId: 201 })]);
    const id = s.events.find(e => e.type === 'goal' && e.teamId === H)!.id;
    // the goal was the other team's: its on-ice players no longer fit
    s = run(s, { type: 'event.update', eventId: id, patch: { teamId: A, playerId: 202 } }).sheet;
    expect([s.game.homeScore, s.game.awayScore]).toEqual([0, 2]);
    expect(s.onIce.filter(o => o.eventId === id)).toEqual([]);
    const r = run(s, { type: 'event.delete', eventId: id });
    expect([r.sheet.game.homeScore, r.sheet.game.awayScore]).toEqual([0, 1]);
    expect(r.effects).toEqual([{ kind: 'edit', eventId: id }]);
    fails(r.sheet, { type: 'event.delete', eventId: id }, /no longer on the game sheet/);
  });
});

describe('penalties', () => {
  it('takes the length from the infraction, or the minutes', () => {
    expect(resolvePenalty(rules, { infraction: 'fighting' })).toEqual({ pim: 5, penaltyClassId: 3, infraction: 'Fighting' });
    expect(resolvePenalty(rules, { infraction: 'Tripping', pim: 4 })).toEqual({ pim: 4, penaltyClassId: 2, infraction: 'Tripping' });
    expect(resolvePenalty(rules, { infraction: 'Tripping', penaltyClassId: 4 })).toEqual({ pim: 10, penaltyClassId: 4, infraction: 'Tripping' });
    expect(resolvePenalty(rules, { infraction: '' })).toEqual({ pim: 2, penaltyClassId: 1, infraction: 'Penalty' });
  });

  it('is recorded with a server for a bench penalty', () => {
    const r = run(liveGame(), { type: 'penalty.add', teamId: A, period: 1, elapsed: 300, infraction: 'Too Many Men', pim: 2, servedById: 204 });
    expect(r.sheet.events.at(-1)).toMatchObject({ type: 'penalty', playerId: null, servedById: 204, pim: 2, penaltyClassId: 1 });
    expect(r.effects[0].kind).toBe('penalty');
  });

  it('keeps who serves any penalty for the player who took it, but never that player', () => {
    const r = run(liveGame(), { type: 'penalty.add', teamId: A, period: 1, elapsed: 300, playerId: 201, infraction: 'Tripping', pim: 2, servedById: 202 });
    expect(r.sheet.events.at(-1)).toMatchObject({ type: 'penalty', playerId: 201, servedById: 202 });
    const same = run(liveGame(), { type: 'penalty.add', teamId: A, period: 1, elapsed: 300, playerId: 201, infraction: 'Tripping', pim: 2, servedById: 201 });
    expect(same.sheet.events.at(-1)).toMatchObject({ playerId: 201, servedById: null });
    fails(liveGame(), { type: 'penalty.add', teamId: A, period: 1, elapsed: 300, playerId: 201, infraction: 'Tripping', pim: 2, servedById: 101 }, /not on that team/);
    // taken back off: the player serves it himself again
    const id = r.sheet.events.at(-1)!.id;
    expect(run(r.sheet, { type: 'event.update', eventId: id, patch: { servedById: null } }).sheet.events.at(-1)).toMatchObject({ playerId: 201, servedById: null });
  });

  it('knows the penalties a league connects to one', () => {
    expect(linkedExtras(rules, 'fighting', 3)).toEqual([{ penaltyClassId: 5, infraction: 'fighting' }]);
    expect(linkedExtras(rules, 'Fighting', 1)).toEqual([]); // a fighting minor comes alone
    expect(linkedExtras(rules, 'Checking from Behind', 1)).toEqual([{ penaltyClassId: 4, infraction: 'Misconduct' }]);
    expect(linkedExtras(rules, 'Checking from Behind', 3)).toEqual([{ penaltyClassId: 4, infraction: 'Misconduct' }]);
    expect(linkedExtras(rules, 'Tripping', 1)).toEqual([]);
    expect(linkedExtras(rules, '  ', 1)).toEqual([]);
    // never the penalty itself, never twice
    const self = { infraction: 'Misconduct', classId: null, addClassId: 4, addInfraction: null };
    expect(linkedExtras({ links: [self, self] }, 'Misconduct', 4)).toEqual([]);
    expect(linkedExtras({ links: [self, self] }, 'Misconduct', 3)).toEqual([{ penaltyClassId: 4, infraction: 'Misconduct' }]);
    // a console saved before there were links
    expect(linkedExtras({ links: undefined as never }, 'Fighting', 3)).toEqual([]);
  });

  it('adds the penalties that come with one, linked to it, and moves and deletes them with it', () => {
    const ctx = context();
    let s = run(liveGame(ctx), {
      type: 'penalty.add', teamId: H, period: 1, elapsed: 300, playerId: 103, infraction: 'Fighting', extras: linkedExtras(rules, 'Fighting', 3),
    }, ctx).sheet;
    const major = s.events.find(e => e.penaltyClassId === 3)!;
    expect(major).toMatchObject({ type: 'penalty', playerId: 103, pim: 5, linkedToId: null });
    expect(s.events.filter(e => e.linkedToId === major.id)).toEqual([expect.objectContaining({
      type: 'penalty', teamId: H, playerId: 103, period: 1, elapsed: 300, infraction: 'Fighting', penaltyClassId: 5, pim: 20,
    })]);

    // another player, another time: it follows
    s = run(s, { type: 'event.update', eventId: major.id, patch: { playerId: 104, elapsed: 361 } }, ctx).sheet;
    expect(s.events.find(e => e.linkedToId === major.id)).toMatchObject({ playerId: 104, elapsed: 361, penaltyClassId: 5 });
    // one more added when it is edited
    s = run(s, { type: 'event.update', eventId: major.id, patch: {}, extras: [{ penaltyClassId: 4, infraction: 'Misconduct' }] }, ctx).sheet;
    expect(s.events.filter(e => e.linkedToId === major.id).map(e => e.penaltyClassId).sort()).toEqual([4, 5]);
    fails(s, { type: 'event.update', eventId: major.id, patch: {}, extras: [{ penaltyClassId: 99, infraction: 'Misconduct' }] }, /no longer in the league/, ctx);
    // a goal never links to anything
    const g = run(s, goal(H, 1, 500, { playerId: 105 }), ctx).sheet.events.find(e => e.type === 'goal')!;
    expect(g.linkedToId).toBeNull();

    s = run(s, { type: 'event.delete', eventId: major.id }, ctx).sheet;
    expect(s.events.filter(e => e.type === 'penalty')).toEqual([]);
  });
});

describe('the clock', () => {
  it('runs, stops and keeps the time', () => {
    const t0 = 5_000_000;
    let s = run(liveGame(), { type: 'clock', action: 'start' }, context(t0)).sheet;
    expect(s.game).toMatchObject({ clockRunning: true, clockStartedAt: t0, clockRemainingMs: 1_200_000 });
    s = run(s, { type: 'clock', action: 'stop' }, context(t0 + 65_000)).sheet;
    expect(s.game).toMatchObject({ clockRunning: false, clockStartedAt: null, clockRemainingMs: 1_135_000 });
    // a stop with the device's time keeps that time
    s = run(s, { type: 'clock', action: 'start', remainingMs: 1_000_000 }, context(t0 + 70_000)).sheet;
    s = run(s, { type: 'clock', action: 'stop', remainingMs: 990_500 }, context(t0 + 99_000)).sheet;
    expect(s.game.clockRemainingMs).toBe(990_500);
  });

  it('ends periods and goes to overtime, then no further in the regular season', () => {
    let r = run(liveGame(), { type: 'clock', action: 'end-period' });
    expect(r.sheet.game.intermission).toBe(true);
    expect(r.effects).toEqual([{ kind: 'period_end' }]);
    fails(r.sheet, { type: 'clock', action: 'start' }, /Start the next period/);
    let s = play(r.sheet, [{ type: 'clock', action: 'next-period' }, { type: 'clock', action: 'next-period' }, { type: 'clock', action: 'next-period' }]);
    expect(s.game.period).toBe(4);
    expect(s.game.clockRemainingMs).toBe(5 * 60_000);
    fails(s, { type: 'clock', action: 'next-period' }, /shootout/);
    s = run(s, { type: 'clock', action: 'prev-period' }).sheet;
    expect(s.game.period).toBe(3);
    r = run(play(sheet({ gameType: 'playoff' }), [{ type: 'game.start' }]), { type: 'clock', action: 'next-period' });
    expect(r.sheet.game.period).toBe(2);
  });

  it('is not run here on the arena clock', () => {
    const s = run(liveGame(), { type: 'meta', clockMode: 'arena' }).sheet;
    fails(s, { type: 'clock', action: 'start' }, /arena clock/);
  });
});

describe('the end of the game', () => {
  it('makes it final, and locks it until it is reopened', () => {
    const s = play(liveGame(), [goal(H, 1, 60, { playerId: 101 })]);
    const r = run(s, { type: 'game.final', finalType: 'REG' });
    expect(r.sheet.game).toMatchObject({ status: 'final', finalType: 'REG', clockRunning: false });
    expect(r.effects).toEqual([{ kind: 'final' }]);
    fails(r.sheet, goal(A, 3, 60, { playerId: 201 }), /final/);
    fails(r.sheet, { type: 'clock', action: 'start' }, /final/);
    // stars and attendance may still be set
    const m = run(r.sheet, { type: 'meta', star1Id: 101, star2Id: 230, attendance: 812 });
    expect(m.sheet.game).toMatchObject({ star1Id: 101, star2Id: 230, attendance: 812 });
    fails(r.sheet, { type: 'meta', star1Id: 101, star2Id: 101 }, /three different players/);
    const signed = play(m.sheet, [{ type: 'signoff', side: 'home', name: 'Coach Home' }, { type: 'signoff', side: 'referee', name: 'Ref One' }], context(42));
    expect(signed.game.officialAt).toBe(42);
    expect(signed.signoffs.map(x => x.side)).toEqual(['home', 'referee']);
    const back = run(signed, { type: 'game.reopen' });
    expect(back.sheet.game).toMatchObject({ status: 'live', finalType: null, officialAt: null });
    expect(back.sheet.signoffs).toEqual([]);
    expect(back.effects).toEqual([{ kind: 'unfinal' }]);
  });

  it('needs a winner in the playoffs and overtime for an OT final', () => {
    fails(play(sheet({ gameType: 'playoff' }), [{ type: 'game.start' }]), { type: 'game.final', finalType: 'REG' }, /needs a winner/);
    fails(play(liveGame(), [goal(H, 1, 60, { playerId: 101 })]), { type: 'game.final', finalType: 'OT' }, /no overtime/);
    fails(liveGame(), { type: 'signoff', side: 'home', name: 'X' }, /once the game is final/);
  });

  it('decides a shootout and counts it as a goal for the winner', () => {
    let s = play(liveGame(), [goal(H, 1, 60, { playerId: 101 }), { type: 'clock', action: 'next-period' },
      goal(A, 2, 60, { playerId: 201 }), { type: 'clock', action: 'next-period' }]);
    fails(s, { type: 'shootout.add', teamId: H, scored: true }, /after overtime/);
    s = run(s, { type: 'clock', action: 'next-period' }).sheet;
    expect(suggestFinalType(s, rules)).toBe('SO');
    s = play(s, [
      { type: 'shootout.add', teamId: A, shooterId: 201, goalieId: 131, scored: false },
      { type: 'shootout.add', teamId: H, shooterId: 101, goalieId: 230, scored: true },
      { type: 'shootout.add', teamId: A, shooterId: 202, goalieId: 131, scored: false },
      { type: 'shootout.add', teamId: H, shooterId: 102, goalieId: 230, scored: true },
    ]);
    expect(shootoutTally(s).winner).toBe(H);
    fails(s, { type: 'game.final', finalType: 'SO', soWinnerTeamId: A }, /other team winning/);
    fails(s, { type: 'game.final', finalType: 'SO' }, /won the shootout/);
    const f = run(s, { type: 'game.final', finalType: 'SO', soWinnerTeamId: H }).sheet;
    expect([f.game.homeScore, f.game.awayScore]).toEqual([2, 1]);
    const back = run(f, { type: 'game.reopen' }).sheet;
    expect([back.game.homeScore, back.game.awayScore]).toEqual([1, 1]);
    // deleting an attempt renumbers the team's later ones
    const del = run(back, { type: 'shootout.delete', attemptId: back.shootout.find(x => x.teamId === H && x.round === 1)!.id }).sheet;
    expect(del.shootout.filter(x => x.teamId === H).map(x => [x.shooterId, x.round])).toEqual([[102, 1]]);
  });
});

describe('lineups', () => {
  it('dresses players with their numbers and refuses the wrong ones', () => {
    const s = run(sheet(), { type: 'lineup.set', teamId: H, players: [{ playerId: 101, number: '#9' }, { playerId: 130, number: null }] }).sheet;
    expect(s.lineup).toEqual([
      { teamId: H, playerId: 101, number: '9', starter: false },
      { teamId: H, playerId: 130, number: null, starter: false },
    ]);
    fails(sheet(), { type: 'lineup.set', teamId: H, players: [{ playerId: 141, number: '41' }] }, /suspension/);
    fails(sheet(), { type: 'lineup.set', teamId: H, players: [{ playerId: 201, number: '1' }] }, /roster/);
    fails(sheet(), { type: 'lineup.set', teamId: H, players: [{ playerId: 101, number: 'AB' }] }, /one to three digits/);
  });

  it('adds one player to the usual lineup', () => {
    const s = run(sheet(), { type: 'lineup.add', teamId: H, playerId: 140, number: '14' }).sheet;
    expect(s.lineup.filter(l => l.teamId === H)).toHaveLength(15);
    expect(s.lineup.find(l => l.playerId === 140)?.number).toBe('14');
  });
});

describe('shots and goalies', () => {
  it('adjusts shots by period and by shooter', () => {
    const s = play(liveGame(), [
      { type: 'shots.adjust', teamId: A, period: 1, delta: 1, playerId: 203 },
      { type: 'shots.adjust', teamId: A, period: 1, delta: 1 },
      { type: 'shots.adjust', teamId: A, period: 1, delta: -5 },
    ]);
    expect(s.shots).toEqual([{ teamId: A, period: 1, shots: 0 }]);
    expect(s.pstats).toEqual([{ ...blankStatRow(203, A), shots: 1 }]);
  });

  it('keeps the counts typed in for a player, and forgets a player with none left', () => {
    let s = play(liveGame(), [
      { type: 'player.stats', playerId: 203, hits: 4, faceoffsWon: 9, faceoffsLost: 6 },
      { type: 'player.stats', playerId: 203, blocks: 2, takeaways: 1, giveaways: 0 },
    ]);
    expect(s.pstats).toEqual([{ ...blankStatRow(203, A), hits: 4, blocks: 2, faceoffsWon: 9, faceoffsLost: 6, takeaways: 1, giveaways: 0 }]);
    s = run(s, { type: 'player.stats', playerId: 203, hits: null, blocks: null, faceoffsWon: null, faceoffsLost: null, takeaways: null }).sheet;
    expect(s.pstats).toHaveLength(1);
    s = run(s, { type: 'player.stats', playerId: 203, giveaways: null }).sheet;
    expect(s.pstats).toEqual([]);
    expect(() => CommandSchema.parse({ type: 'player.stats', playerId: 203, hits: 100 })).toThrow();
  });

  it('pulls and returns a goalie', () => {
    let s = run(liveGame(), { type: 'goalie.set', teamId: A, period: 1, elapsed: 1100, playerId: null }).sheet;
    fails(s, { type: 'goalie.set', teamId: A, period: 1, elapsed: 1110, playerId: null }, /already empty/);
    s = run(s, { type: 'goalie.set', teamId: A, period: 1, elapsed: 1120, playerId: 230 }).sheet;
    expect(s.events.filter(e => e.type === 'goalie' && e.teamId === A).map(e => e.playerId)).toEqual([230, null, 230]);
    fails(s, { type: 'goalie.set', teamId: A, period: 1, elapsed: 1130, playerId: 230 }, /already in net/);
  });
});

describe('commands from the device', () => {
  it('swap temporary ids for saved ones', () => {
    const c = CommandSchema.parse({ type: 'event.delete', eventId: -3 });
    expect(withIds(c, id => (id === -3 ? 77 : undefined))).toEqual({ type: 'event.delete', eventId: 77 });
    expect(withIds(c, () => undefined)).toBeNull();
    expect(withIds(CommandSchema.parse({ type: 'event.delete', eventId: 5 }), () => undefined)).toEqual({ type: 'event.delete', eventId: 5 });
  });

  it('are checked before they reach the reducer', () => {
    expect(RequestSchema.safeParse({ requestId: 'abc', command: { type: 'game.start' } }).success).toBe(false);
    expect(RequestSchema.safeParse({ requestId: 'r-12345', command: { type: 'nope' } }).success).toBe(false);
    expect(CommandSchema.safeParse({ type: 'shots.adjust', teamId: H, period: 1, delta: 9 }).success).toBe(false);
    expect(CommandSchema.safeParse({ type: 'signoff', side: 'home', name: 'A', signature: '<script>' }).success).toBe(false);
  });
});

describe('time helpers', () => {
  it('reads and shows clock times', () => {
    expect(parseClock('12:34')).toBe(754);
    expect(parseClock('1234')).toBe(754);
    expect(parseClock('5')).toBe(300);
    expect(parseClock('1:75')).toBeNull();
    expect(clockFace(42_300)).toBe('0:42.3');
    expect(clockFace(605_000)).toBe('10:05');
    expect(periodName(5, 3)).toBe('2nd overtime');
  });
});
