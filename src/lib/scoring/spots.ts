// Where shots come from (settings.shotMap; saved in shot_locations): the rink they are drawn on,
// words for a spot ("slot, 18 ft") and the spots the demo league's games get. A spot is on the half
// of the ice the shooting team attacks: x from 0 at the centre red line to 1000 at the end boards
// (the goal line at 890), y from 0 to 1000 across the ice, left to right as the shooter faces the net.
// The drawing works in feet on a 200 by 85 ft rink. Pure.
import type { ShotSpot, SpotKind } from './types';

/** The half rink in feet: centre red line to the end boards, and across. */
export const HALF_FT = { length: 100, width: 85 } as const;
export const RINK_FT = {
  /** centre red line to the blue line */
  blueLine: 25,
  /** centre red line to the goal line */
  goalLine: 89,
  /** end-zone face-off circles: from the centre red line, from the middle of the ice, radius */
  circleX: 69,
  circleY: 22,
  circleR: 15,
  /** the net is 6 ft wide and 40 in deep; the crease a 6 ft half circle */
  netHalfWidth: 3,
  netDepth: 40 / 12,
  creaseR: 6,
  cornerR: 28,
} as const;

export const SPOT_LABEL: Record<SpotKind, string> = {
  shot: 'On goal',
  goal: 'Goal',
  miss: 'Missed the net',
  block: 'Blocked',
};

/** A spot in feet on the half rink (net on the right): x along the ice, y across from the shooter's left. */
export function spotFeet(p: { x: number; y: number }): { x: number; y: number } {
  return { x: (p.x / 1000) * HALF_FT.length, y: (p.y / 1000) * HALF_FT.width };
}

/** Back from feet to a spot's coordinates (0 to 1000 each). */
export function feetSpot(x: number, y: number): { x: number; y: number } {
  const c = (v: number) => Math.max(0, Math.min(1000, Math.round(v)));
  return { x: c((x / HALF_FT.length) * 1000), y: c((y / HALF_FT.width) * 1000) };
}

/** Feet from the middle of the net's goal line. */
export function distanceFt(p: { x: number; y: number }): number {
  const f = spotFeet(p);
  return Math.hypot(RINK_FT.goalLine - f.x, f.y - HALF_FT.width / 2);
}

/**
 * Where a spot is, in hockey words: "Slot", "High slot", "Left point", "Right circle", "Behind the
 * net", "Neutral zone"... (left and right as the shooter faces the net).
 */
export function spotZone(p: { x: number; y: number }): string {
  const f = spotFeet(p);
  const dy = f.y - HALF_FT.width / 2;
  const side = dy < 0 ? 'Left' : 'Right';
  if (f.x < RINK_FT.blueLine) return 'Neutral zone';
  if (f.x > RINK_FT.goalLine) return Math.abs(dy) <= 12 ? 'Behind the net' : `${side} corner`;
  if (distanceFt(p) <= RINK_FT.creaseR + 1) return 'In the crease';
  if (Math.abs(dy) <= 10 && f.x >= RINK_FT.circleX) return 'Slot';
  if (Math.abs(dy) <= 10 && f.x >= 52) return 'High slot';
  if (f.x <= 38) return Math.abs(dy) <= 12 ? 'Centre point' : `${side} point`;
  if (Math.hypot(f.x - RINK_FT.circleX, Math.abs(dy) - RINK_FT.circleY) <= RINK_FT.circleR) return `${side} circle`;
  return `${side} wing`;
}

/** "Slot, 18 ft" */
export function spotWords(p: { x: number; y: number }): string {
  return `${spotZone(p)}, ${Math.round(distanceFt(p))} ft`;
}

/** The spots of one period (all of them when period is null), oldest first. */
export function spotsOf(spots: ShotSpot[] | undefined, period: number | null, teamId?: number): ShotSpot[] {
  return (spots ?? []).filter(s => (period == null || s.period === period) && (teamId == null || s.teamId === teamId));
}

// ---------------------------------------------------------------------------------------------
// Demo spots
// ---------------------------------------------------------------------------------------------

type Zone = [weight: number, x: [number, number], dy: [number, number]];

// where each kind of shot comes from, in feet: [weight, from the centre line, across from the middle]
const ZONES: Record<SpotKind, Zone[]> = {
  goal: [[55, [72, 86], [-8, 8]], [20, [83, 88], [-5, 5]], [15, [56, 72], [-10, 10]], [6, [60, 76], [-30, -14]], [6, [60, 76], [14, 30]], [4, [28, 38], [-25, 25]]],
  shot: [[28, [70, 86], [-9, 9]], [16, [54, 70], [-11, 11]], [24, [27, 38], [-32, 32]], [9, [58, 78], [-34, -13]], [9, [58, 78], [13, 34]], [7, [76, 88], [-30, -15]], [7, [76, 88], [15, 30]]],
  miss: [[16, [70, 86], [-10, 10]], [18, [52, 70], [-12, 12]], [34, [26, 40], [-36, 36]], [16, [56, 80], [-36, -12]], [16, [56, 80], [12, 36]]],
  block: [[50, [27, 40], [-34, 34]], [30, [48, 66], [-14, 14]], [20, [56, 76], [-34, 34]]],
};

/** A believable spot for a kind of shot, drawn with the random numbers r gives (0 to 1). */
export function demoSpot(kind: SpotKind, r: () => number): { x: number; y: number } {
  const zones = ZONES[kind];
  let pick = r() * zones.reduce((s, z) => s + z[0], 0);
  let zone = zones[0];
  for (const z of zones) {
    pick -= z[0];
    if (pick <= 0) {
      zone = z;
      break;
    }
  }
  const between = ([a, b]: [number, number]) => a + (b - a) * r();
  return feetSpot(between(zone[1]), HALF_FT.width / 2 + between(zone[2]));
}

/** A small seeded random number generator, so a demo game's spots are the same every time. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a finished game's sheet says, for the demo league's spots. */
export interface DemoGameFacts {
  gameId: number;
  /** seconds in each period (index 1 is the first) */
  lengths: number[];
  regulation: number;
  goals: { id: number; teamId: number; period: number; elapsed: number; playerId: number | null; strength: string | null }[];
  shots: { teamId: number; period: number; shots: number }[];
  lineup: { teamId: number; playerId: number; position: string }[];
  /** the players' shots, where the league keeps them */
  pstats: { teamId: number; playerId: number; shots: number | null }[];
}

export type DemoSpotRow = Omit<ShotSpot, 'id'>;

/**
 * A finished demo game's spots, from what its sheet says: a 'goal' spot for every goal (linked to
 * it), spots on goal up to each team's shots in each period (the goals are among them), shooters as
 * the players' shots allow (never more spots than shots), some shots that missed the net or were
 * blocked, and nothing after a sudden-death winner. Seeded by the game, so always the same.
 */
export function demoGameSpots(f: DemoGameFacts): DemoSpotRow[] {
  const r = seededRandom(f.gameId * 104_729 + 17);
  const out: DemoSpotRow[] = [];
  const weighted = <T>(list: T[], w: (x: T) => number): T => {
    let left = r() * list.reduce((n, x) => n + w(x), 0);
    for (const x of list) {
      left -= w(x);
      if (left <= 0) return x;
    }
    return list[list.length - 1];
  };
  const last = f.goals.at(-1);
  const ends = last && last.period > f.regulation ? last : null;
  const teamIds = [...new Set([...f.shots.map(x => x.teamId), ...f.goals.map(x => x.teamId)])].sort((a, b) => a - b);
  for (const teamId of teamIds) {
    const goals = f.goals.filter(x => x.teamId === teamId);
    const skaters = f.lineup.filter(x => x.teamId === teamId && x.position !== 'G');
    const dressed = new Set(f.lineup.filter(x => x.teamId === teamId).map(x => x.playerId));
    // the shooters of the shots on goal: each player's shots less their goals, shuffled
    const counted = f.pstats.filter(x => x.teamId === teamId && (!dressed.size || dressed.has(x.playerId)));
    const pool: number[] = [];
    for (const x of counted) {
      const scored = goals.filter(e => e.playerId === x.playerId).length;
      for (let i = 0; i < (x.shots ?? 0) - scored; i++) pool.push(x.playerId);
    }
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    // a league that keeps no players' shots: likely shooters (forwards shoot more)
    const likely = (dWeight: number) => (skaters.length ? weighted(skaters, x => (x.position === 'D' ? dWeight : 1)).playerId : null);
    const periods = [...new Set([...f.shots.filter(x => x.teamId === teamId).map(x => x.period), ...goals.map(x => x.period)])].sort((a, b) => a - b);
    for (const period of periods) {
      const end = ends && ends.period === period ? ends.elapsed : (f.lengths[period] ?? f.lengths[f.lengths.length - 1] ?? 1200);
      const at = () => Math.min(Math.max(0, end - 1), Math.floor(r() * end));
      const add = (kind: SpotKind, playerId: number | null, elapsed: number, eventId: number | null = null, from: SpotKind = kind) =>
        out.push({ teamId, playerId, eventId, period, elapsed, kind, ...demoSpot(from, r) });
      const inPeriod = goals.filter(e => e.period === period);
      // an empty-net goal comes from further out
      for (const e of inPeriod) add('goal', e.playerId, e.elapsed, e.id, e.strength === 'EN' ? 'shot' : 'goal');
      const total = f.shots.find(x => x.teamId === teamId && x.period === period)?.shots ?? 0;
      const onGoal = Math.max(0, total - inPeriod.length);
      for (let i = 0; i < onGoal; i++) add('shot', counted.length ? pool.pop() ?? null : likely(0.55), at());
      const misses = Math.round(onGoal * (0.3 + r() * 0.2));
      for (let i = 0; i < misses; i++) add('miss', likely(0.7), at());
      const blocks = Math.round(onGoal * (0.18 + r() * 0.14));
      for (let i = 0; i < blocks; i++) add('block', likely(1.4), at());
    }
  }
  // in the order they happened, as a scorekeeper would have tapped them
  return out.sort((a, b) => a.period - b.period || (a.elapsed ?? 0) - (b.elapsed ?? 0));
}
