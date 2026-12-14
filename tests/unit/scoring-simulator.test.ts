import { describe, expect, it } from 'vitest';
import { type Command, CommandSchema } from '@/lib/scoring/commands';
import { applyCommand, shootoutTally } from '@/lib/scoring/reducer';
import { scribble, simulateStep, type SimOptions } from '@/lib/scoring/simulator';
import type { Sheet } from '@/lib/scoring/types';
import { A, context, H, liveGame, play, roster, rules, sheet } from './scoring-fixtures';

// seeded random numbers, so every run plays the same game
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const signers: SimOptions['signers'] = {
  away: { name: 'Ana Visitor', title: 'Head coach' },
  home: { name: 'Hal Home', title: 'Head coach' },
  referee: { name: 'Rita Ref' },
};

/** Step a game until it is final (or maxSteps), applying every command like the server does. */
function playOut(start: Sheet, o: { seed: number; speed?: number; maxSteps?: number; gameType?: string; withSigners?: boolean; shotMap?: boolean }) {
  const random = seeded(o.seed);
  let s = start;
  let now = 5_000_000;
  let changedAt = now;
  const sent: Command[] = [];
  const r = { ...rules, shootout: o.gameType !== 'playoff', ...(o.shotMap ? { shotMap: true } : {}) };
  for (let i = 0; i < (o.maxSteps ?? 2000) && s.game.status !== 'final'; i++) {
    const cmds = simulateStep(s, r, roster(), {
      now, random, tickSec: 5, speed: o.speed ?? 60, changedAt, startsAt: now - 1000, signers: o.withSigners ? signers : undefined,
    });
    for (const c of cmds) {
      const cmd = CommandSchema.parse(c); // every command is one the console could send
      s = applyCommand(s, cmd, context(now, { rules: r })).sheet;
      sent.push(cmd);
      changedAt = now;
    }
    // after the final, the sheet takes the stars and the signatures
    now += 5000;
  }
  return { sheet: s, sent };
}

describe('the demo simulator', () => {
  it('starts a game at puck drop, and only then', () => {
    const s = sheet({ status: 'scheduled' });
    const opts = (now: number, startsAt: number | null): SimOptions => ({ now, random: () => 0.5, tickSec: 5, changedAt: 0, startsAt });
    expect(simulateStep(s, rules, roster(), opts(1000, 2000))).toEqual([]);
    expect(simulateStep(s, rules, roster(), opts(2000, 2000))).toEqual([{ type: 'game.start', clockMode: 'run' }, { type: 'clock', action: 'start' }]);
    // a game long past its time is left for a person to deal with
    expect(simulateStep(s, rules, roster(), opts(2000 + 3 * 3_600_000, 2000))).toEqual([]);
    expect(simulateStep(s, rules, roster(), opts(2000, null))).toEqual([]);
    expect(simulateStep({ ...s, game: { ...s.game, status: 'final' } }, rules, roster(), opts(2000, 0))).toEqual([]);
  });

  it('plays a whole game through the console commands, to a signed final', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const start = play(sheet(), [{ type: 'game.start' }], context(5_000_000));
      const { sheet: s, sent } = playOut(start, { seed, withSigners: true });
      const g = s.game;
      expect(g.status).toBe('final');
      // the score is the goals on the sheet (and the shootout winner)
      const goals = (t: number) => s.events.filter(e => e.type === 'goal' && e.teamId === t).length;
      if (g.finalType === 'SO') {
        expect(goals(H)).toBe(goals(A));
        expect(g.soWinnerTeamId).toBe(shootoutTally(s).winner);
      } else {
        expect([g.homeScore, g.awayScore]).toEqual([goals(H), goals(A)]);
        expect(g.homeScore).not.toBe(g.awayScore);
      }
      expect(g.period).toBeGreaterThanOrEqual(3);
      // shots recorded, every goal counted as a shot, a few penalties
      const shots = (t: number) => s.shots.filter(x => x.teamId === t).reduce((n, x) => n + x.shots, 0);
      expect(shots(H)).toBeGreaterThanOrEqual(goals(H));
      expect(shots(A)).toBeGreaterThanOrEqual(goals(A));
      expect(shots(H) + shots(A)).toBeGreaterThan(20);
      expect(sent.some(c => c.type === 'penalty.add')).toBe(true);
      // three stars, a crowd, and the game sheet signed by both coaches and the referee
      expect(g.star1Id).not.toBeNull();
      expect(g.attendance).toBeGreaterThan(0);
      expect(s.signoffs.map(x => x.side).sort()).toEqual(['away', 'home', 'referee']);
      expect(g.officialAt).not.toBeNull();
    }
  });

  it('logs where the shots come from in a league that records shot locations', () => {
    for (const seed of [11, 12, 13]) {
      const start = play(sheet(), [{ type: 'game.start' }], context(5_000_000, { rules: { ...rules, shotMap: true } }));
      const { sheet: s, sent } = playOut(start, { seed, shotMap: true });
      expect(s.game.status).toBe('final');
      // the shots come as spots, never twice
      expect(sent.some(c => c.type === 'shots.adjust')).toBe(false);
      const spots = s.spots ?? [];
      const goals = s.events.filter(e => e.type === 'goal');
      expect(spots.filter(x => x.kind === 'goal').map(x => x.eventId).sort()).toEqual(goals.map(e => e.id).sort());
      // each period's shots are its spots on goal and its goals
      for (const row of s.shots) {
        const onGoal = spots.filter(x => x.teamId === row.teamId && x.period === row.period && (x.kind === 'shot' || x.kind === 'goal')).length;
        expect(onGoal).toBe(row.shots);
      }
      expect(spots.some(x => x.kind === 'miss')).toBe(true);
      expect(spots.some(x => x.kind === 'block')).toBe(true);
      // a spot's shooter dresses for the team
      for (const x of spots.filter(y => y.playerId)) expect(s.lineup.some(l => l.teamId === x.teamId && l.playerId === x.playerId)).toBe(true);
    }
  });

  it('times the intermission from the last change, then starts the next period', () => {
    let s = liveGame();
    s = play(s, [{ type: 'clock', action: 'end-period' }]);
    const o = (now: number): SimOptions => ({ now, random: () => 0.99, tickSec: 5, changedAt: 1_000_000 });
    expect(simulateStep(s, rules, roster(), o(1_000_000 + 60_000))).toEqual([]);
    expect(simulateStep(s, rules, roster(), o(1_000_000 + 91_000))).toEqual([{ type: 'clock', action: 'next-period' }, { type: 'clock', action: 'start' }]);
  });

  it('settles a tie after overtime with a shootout, and plays more overtime in the playoffs', () => {
    const tiedAfterOT = (gameType: string) => {
      let s = play(sheet({ gameType }), [{ type: 'game.start' }]);
      s = play(s, [
        { type: 'clock', action: 'next-period' }, { type: 'clock', action: 'next-period' }, { type: 'clock', action: 'next-period' },
        { type: 'clock', action: 'end-period' },
      ], context(1_000_000, { rules: { ...rules, shootout: gameType !== 'playoff' } }));
      return s;
    };
    const regular = tiedAfterOT('regular');
    expect(regular.game.period).toBe(4);
    const cmds = simulateStep(regular, rules, roster(), { now: 9_000_000, random: seeded(7), tickSec: 5, changedAt: 0 });
    expect(cmds.filter(c => c.type === 'shootout.add').length).toBeGreaterThanOrEqual(3);
    const final = cmds.find(c => c.type === 'game.final');
    expect(final).toMatchObject({ finalType: 'SO' });
    const done = play(regular, cmds, context(9_000_000));
    expect(done.game.status).toBe('final');
    expect(done.game.soWinnerTeamId).toBe(shootoutTally(done).winner);
    expect(Math.abs(done.game.homeScore - done.game.awayScore)).toBe(1);

    const playoff = tiedAfterOT('playoff');
    const prules = { ...rules, shootout: false, periodLengths: rules.periodLengths };
    expect(simulateStep(playoff, prules, roster(), { now: 9_000_000, random: seeded(7), tickSec: 5, changedAt: 0 }))
      .toEqual([{ type: 'clock', action: 'next-period' }, { type: 'clock', action: 'start' }]);
  });

  it('pulls the goalie of a team down by a goal late in the third, and puts him back once it is tied', () => {
    let s = liveGame();
    s = play(s, [
      { type: 'clock', action: 'next-period' }, { type: 'clock', action: 'next-period' },
      { type: 'goal.add', teamId: H, period: 3, elapsed: 600, playerId: 101 },
      { type: 'clock', action: 'start', remainingMs: 60_000 },
    ]);
    // random 0.5: the pull happens (under 0.6), nothing else does at this speed
    const pull = simulateStep(s, rules, roster(), { now: 1_000_000, random: () => 0.5, tickSec: 5, changedAt: 0 });
    expect(pull[0]).toMatchObject({ type: 'goalie.set', teamId: A, playerId: null });
    s = play(s, pull);
    s = play(s, [{ type: 'goal.add', teamId: A, period: 3, elapsed: 1150, playerId: 201 }]);
    const back = simulateStep(s, rules, roster(), { now: 1_000_000, random: () => 0.99, tickSec: 5, changedAt: 0 });
    expect(back[0]).toMatchObject({ type: 'goalie.set', teamId: A, playerId: 230 });
  });

  it('signs with a stroke the game sheet can draw', () => {
    const path = scribble('Émile Brodeur', seeded(3));
    expect(path).toMatch(/^[MLQCZ0-9.,\s-]*$/);
    expect(path.startsWith('M')).toBe(true);
    expect(path).toContain('L');
    expect(CommandSchema.safeParse({ type: 'signoff', side: 'referee', name: 'Rita Ref', signature: path }).success).toBe(true);
  });
});
