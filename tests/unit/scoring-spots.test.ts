import { describe, expect, it } from 'vitest';
import { CommandSchema, referencedIds, withIds } from '@/lib/scoring/commands';
import { applyCommand, CommandError, NO_SHOT_MAP } from '@/lib/scoring/reducer';
import { demoSpot, distanceFt, feetSpot, spotFeet, spotsOf, spotWords, spotZone } from '@/lib/scoring/spots';
import type { Sheet, SheetRules } from '@/lib/scoring/types';
import { gameSpots } from '@/server/demo/game-day';
import { A, context, H, liveGame, play, rules, sheet } from './scoring-fixtures';

// a league that records where shots come from
const mapped: SheetRules = { ...rules, shotMap: true };
const on = (now = 1_000_000, over: Partial<SheetRules> = {}) => context(now, { rules: { ...mapped, ...over } });
const run = (s: Sheet, cmd: unknown, ctx = on()) => applyCommand(s, CommandSchema.parse(cmd), ctx);
const fails = (s: Sheet, cmd: unknown, msg: RegExp | string, ctx = on()) => {
  let err: unknown;
  try {
    run(s, cmd, ctx);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CommandError);
  expect((err as Error).message).toMatch(msg);
};
const shotsOf = (s: Sheet, teamId: number, period = 1) => s.shots.find(x => x.teamId === teamId && x.period === period)?.shots ?? 0;
const SLOT = { x: 800, y: 500 };
const spot = (teamId: number, extra: Record<string, unknown> = {}) => ({ type: 'spot.add', teamId, period: 1, elapsed: 65, ...SLOT, kind: 'shot', ...extra });

describe('logging where shots come from', () => {
  it('counts a shot on goal exactly like the shot button: the team’s shots and the shooter’s', () => {
    const s0 = liveGame(on());
    const r = run(s0, spot(H, { playerId: 101 }));
    expect(r.createdId).toBeLessThan(0);
    expect(r.change).toBe('shots');
    expect(r.sheet.spots).toEqual([{ id: r.createdId, teamId: H, playerId: 101, eventId: null, period: 1, elapsed: 65, x: 800, y: 500, kind: 'shot' }]);
    expect(shotsOf(r.sheet, H)).toBe(1);
    expect(r.sheet.pstats.find(p => p.playerId === 101)?.shots).toBe(1);
    const button = run(s0, { type: 'shots.adjust', teamId: H, period: 1, delta: 1, playerId: 101 });
    expect(r.sheet.shots).toEqual(button.sheet.shots);
    expect(r.sheet.pstats).toEqual(button.sheet.pstats);
  });

  it('leaves the shot count alone for a miss or a block, and the player’s shots where the league keeps none', () => {
    const s0 = liveGame(on());
    const s = play(s0, [spot(A, { kind: 'miss', playerId: 201 }), spot(A, { kind: 'block', playerId: 202, x: 300, y: 100 })], on());
    expect(s.spots?.map(x => x.kind)).toEqual(['miss', 'block']);
    expect(shotsOf(s, A)).toBe(0);
    expect(s.pstats).toEqual([]);
    // no players' shots kept: a shot on goal counts for the team only
    const ctx = on(1_000_000, { stats: { inputs: ['toiSeconds'], plusMinus: false } });
    const t = run(liveGame(ctx), spot(H, { playerId: 102 }), ctx).sheet;
    expect(shotsOf(t, H)).toBe(1);
    expect(t.pstats).toEqual([]);
    // without a shooter, or a clock
    const u = run(s0, spot(H, { elapsed: null })).sheet;
    expect(u.spots?.[0]).toMatchObject({ playerId: null, elapsed: null });
    expect(shotsOf(u, H)).toBe(1);
  });

  it('refuses a spot the league, the team or the ice does not allow', () => {
    const s0 = liveGame(on());
    fails(s0, spot(H), NO_SHOT_MAP, context());
    fails(s0, spot(99), /team/i);
    fails(s0, spot(H, { playerId: 201 }), /isn't dressed for that team/);
    fails(s0, spot(H, { playerId: 140 }), /isn't dressed for that team/); // injured, not in the lineup
    fails(s0, spot(H, { period: 2 }), /hasn't reached that period/);
    fails(s0, spot(H, { elapsed: 1300 }), /20 minutes long/);
    // the command itself: coordinates 0 to 1000, a kind the console logs (a goal's spot comes with the goal)
    expect(() => CommandSchema.parse(spot(H, { x: 1001 }))).toThrow(/Tap a spot on the ice/);
    expect(() => CommandSchema.parse(spot(H, { y: -1 }))).toThrow(/Tap a spot on the ice/);
    expect(() => CommandSchema.parse(spot(H, { x: 10.5 }))).toThrow();
    expect(() => CommandSchema.parse(spot(H, { kind: 'goal' }))).toThrow();
  });

  it('deletes a spot, taking its shot back', () => {
    const s0 = liveGame(on());
    const r = run(s0, spot(H, { playerId: 101 }));
    const s = run(r.sheet, { type: 'spot.delete', spotId: r.createdId }).sheet;
    expect(s.spots).toEqual([]);
    expect(shotsOf(s, H)).toBe(0);
    expect(s.pstats.find(p => p.playerId === 101)?.shots ?? 0).toBe(0);
    fails(s, { type: 'spot.delete', spotId: r.createdId }, /no longer on the game sheet/);
    // a miss goes without touching the shots
    const m = run(s0, spot(H, { kind: 'miss' }));
    const withShot = run(m.sheet, { type: 'shots.adjust', teamId: H, period: 1, delta: 1 }).sheet;
    expect(shotsOf(run(withShot, { type: 'spot.delete', spotId: m.createdId }).sheet, H)).toBe(1);
  });

  it('keeps a goal’s spot with its goal: placed, moved, cleared, and gone with it', () => {
    const s0 = liveGame(on());
    const r = run(s0, { type: 'goal.add', teamId: H, period: 1, elapsed: 300, playerId: 103, addShot: true, spot: { x: 850, y: 470 } });
    const goalId = r.createdId!;
    expect(r.sheet.spots).toEqual([expect.objectContaining({ teamId: H, playerId: 103, eventId: goalId, period: 1, elapsed: 300, x: 850, y: 470, kind: 'goal' })]);
    // the goal's own shot is counted once (by the goal), not again by its spot
    expect(shotsOf(r.sheet, H)).toBe(1);
    // the spot can't be deleted on its own
    fails(r.sheet, { type: 'spot.delete', spotId: r.sheet.spots![0].id }, /belongs to a goal/);
    // the goal changes: scorer and time follow; left out, the spot stays where it was
    const moved = run(r.sheet, { type: 'event.update', eventId: goalId, playerId: 104, elapsed: 320 }).sheet;
    expect(moved.spots?.[0]).toMatchObject({ playerId: 104, elapsed: 320, x: 850, y: 470 });
    const placed = run(moved, { type: 'event.update', eventId: goalId, spot: { x: 700, y: 300 } }).sheet;
    expect(placed.spots?.[0]).toMatchObject({ x: 700, y: 300, kind: 'goal' });
    expect(run(placed, { type: 'event.update', eventId: goalId, spot: null }).sheet.spots).toEqual([]);
    expect(run(placed, { type: 'event.delete', eventId: goalId }).sheet.spots).toEqual([]);
    // a goal edited later gets its spot then
    const plain = run(s0, { type: 'goal.add', teamId: A, period: 1, elapsed: 30, playerId: 205 });
    const later = run(plain.sheet, { type: 'event.update', eventId: plain.createdId, spot: { x: 900, y: 520 } }).sheet;
    expect(later.spots).toEqual([expect.objectContaining({ eventId: plain.createdId, teamId: A, playerId: 205, kind: 'goal' })]);
  });

  it('records no goal spot where the league records none', () => {
    const s0 = liveGame();
    const r = applyCommand(s0, CommandSchema.parse({ type: 'goal.add', teamId: H, period: 1, elapsed: 300, playerId: 103, spot: SLOT }), context());
    expect(r.sheet.spots).toEqual([]);
  });

  it('swaps a spot’s temporary id for the saved one, like the other deletes', () => {
    const c = CommandSchema.parse({ type: 'spot.delete', spotId: -4 });
    expect(referencedIds(c)).toEqual([-4]);
    expect(withIds(c, id => (id === -4 ? 77 : undefined))).toEqual({ type: 'spot.delete', spotId: 77 });
    expect(withIds(c, () => undefined)).toBeNull();
    const saved = CommandSchema.parse({ type: 'spot.delete', spotId: 12 });
    expect(withIds(saved, () => undefined)).toBe(saved);
  });

  it('is kept by a sheet from before shot locations', () => {
    const old = { ...liveGame(on()) } as Sheet;
    delete old.spots;
    expect(run(old, spot(H)).sheet.spots).toHaveLength(1);
    expect(sheet().spots).toBeUndefined();
  });
});

describe('the rink', () => {
  it('turns spots into feet and back', () => {
    expect(spotFeet({ x: 890, y: 500 })).toEqual({ x: 89, y: 42.5 });
    expect(feetSpot(89, 42.5)).toEqual({ x: 890, y: 500 });
    expect(feetSpot(-5, 100)).toEqual({ x: 0, y: 1000 });
    expect(Math.round(distanceFt({ x: 890, y: 500 }))).toBe(0);
    expect(Math.round(distanceFt({ x: 700, y: 500 }))).toBe(19);
  });

  it('names where a shot came from', () => {
    expect(spotZone({ x: 100, y: 500 })).toBe('Neutral zone');
    expect(spotZone({ x: 880, y: 500 })).toBe('In the crease');
    expect(spotZone({ x: 760, y: 500 })).toBe('Slot');
    expect(spotZone({ x: 600, y: 520 })).toBe('High slot');
    expect(spotZone({ x: 320, y: 150 })).toBe('Left point');
    expect(spotZone({ x: 320, y: 850 })).toBe('Right point');
    expect(spotZone({ x: 320, y: 500 })).toBe('Centre point');
    expect(spotZone({ x: 950, y: 500 })).toBe('Behind the net');
    expect(spotZone({ x: 950, y: 50 })).toBe('Left corner');
    expect(spotZone({ x: 690, y: 240 })).toBe('Left circle');
    expect(spotWords({ x: 700, y: 500 })).toBe('Slot, 19 ft');
  });

  it('picks a period’s spots, and a team’s', () => {
    const list = [
      { id: 1, teamId: H, playerId: null, eventId: null, period: 1, elapsed: 5, x: 1, y: 1, kind: 'shot' as const },
      { id: 2, teamId: A, playerId: null, eventId: null, period: 2, elapsed: 5, x: 1, y: 1, kind: 'miss' as const },
    ];
    expect(spotsOf(list, 1).map(s => s.id)).toEqual([1]);
    expect(spotsOf(list, null).map(s => s.id)).toEqual([1, 2]);
    expect(spotsOf(list, null, A).map(s => s.id)).toEqual([2]);
    expect(spotsOf(undefined, 1)).toEqual([]);
  });

  it('draws believable demo spots: on the ice, goals close in, blocks out high', () => {
    let a = 7;
    const r = () => ((a = (a * 16807) % 2147483647) / 2147483647);
    const goals = Array.from({ length: 300 }, () => demoSpot('goal', r));
    const blocks = Array.from({ length: 300 }, () => demoSpot('block', r));
    for (const p of [...goals, ...blocks]) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(1000);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(1000);
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    }
    const avg = (l: { x: number; y: number }[]) => l.reduce((n, p) => n + distanceFt(p), 0) / l.length;
    expect(avg(goals)).toBeLessThan(25);
    expect(avg(blocks)).toBeGreaterThan(avg(goals) + 10);
    // every spot is in the attacking zone
    expect([...goals, ...blocks].every(p => spotZone(p) !== 'Neutral zone')).toBe(true);
  });
});

describe('the demo league’s spots', () => {
  const facts = {
    leagueId: 1, gameId: 42, lengths: [0, 1200, 1200, 1200, 300], regulation: 3,
    goals: [
      { id: 501, teamId: H, period: 1, elapsed: 100, playerId: 101, strength: 'EV' },
      { id: 502, teamId: A, period: 3, elapsed: 1100, playerId: 201, strength: 'EN' },
      { id: 503, teamId: H, period: 4, elapsed: 140, playerId: 102, strength: 'EV' },
    ],
    shots: [
      { teamId: H, period: 1, shots: 9 }, { teamId: H, period: 2, shots: 7 }, { teamId: H, period: 3, shots: 8 }, { teamId: H, period: 4, shots: 2 },
      { teamId: A, period: 1, shots: 6 }, { teamId: A, period: 2, shots: 10 }, { teamId: A, period: 3, shots: 5 }, { teamId: A, period: 4, shots: 1 },
    ],
    lineup: [
      ...[101, 102, 103, 109].map(playerId => ({ teamId: H, playerId, position: playerId === 109 ? 'D' : 'F' })),
      { teamId: H, playerId: 130, position: 'G' },
      ...[201, 202, 209].map(playerId => ({ teamId: A, playerId, position: playerId === 209 ? 'D' : 'F' })),
      { teamId: A, playerId: 230, position: 'G' },
    ],
    // the home team's players' shots are kept (the scorers' goals among them); the away team's aren't
    pstats: [{ teamId: H, playerId: 101, shots: 6 }, { teamId: H, playerId: 102, shots: 3 }, { teamId: H, playerId: 103, shots: 2 }],
  };
  const rows = gameSpots(facts);

  it('matches the game sheet: a linked spot for each goal, shots on goal up to the period’s shots', () => {
    const goalSpots = rows.filter(r => r.kind === 'goal');
    expect(goalSpots.map(r => [r.eventId, r.teamId, r.playerId, r.period, r.elapsed])).toEqual([
      [501, H, 101, 1, 100], [502, A, 201, 3, 1100], [503, H, 102, 4, 140],
    ]);
    for (const s of facts.shots) {
      const onGoal = rows.filter(r => r.teamId === s.teamId && r.period === s.period && (r.kind === 'shot' || r.kind === 'goal')).length;
      expect(onGoal).toBe(s.shots);
    }
    expect(rows.some(r => r.kind === 'miss')).toBe(true);
    expect(rows.some(r => r.kind === 'block')).toBe(true);
    for (const r of rows) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x).toBeLessThanOrEqual(1000);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeLessThanOrEqual(1000);
      expect(r.leagueId).toBe(1);
      expect(r.gameId).toBe(42);
    }
  });

  it('never gives a player more spots on goal than shots, and stops at the overtime winner', () => {
    for (const p of facts.pstats) {
      const mine = rows.filter(r => r.playerId === p.playerId && (r.kind === 'shot' || r.kind === 'goal')).length;
      expect(mine).toBeLessThanOrEqual(p.shots);
    }
    // the away team keeps no players' shots: its shooters are its dressed skaters
    const away = rows.filter(r => r.teamId === A && r.playerId != null).map(r => r.playerId);
    expect(away.every(pid => [201, 202, 209].includes(pid!))).toBe(true);
    expect(rows.filter(r => r.period === 4).every(r => (r.elapsed ?? 0) <= 140)).toBe(true);
    expect(rows.filter(r => r.period <= 3).every(r => (r.elapsed ?? 0) < 1200)).toBe(true);
  });

  it('draws the same spots for the same game every time', () => {
    expect(gameSpots(facts)).toEqual(rows);
    expect(gameSpots({ ...facts, gameId: 43 })).not.toEqual(rows);
  });
});
