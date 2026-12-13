// Made-up numbers a scorekeeper types in for each skater after a demo game: shots on goal, time on
// ice, hits, blocked shots, faceoffs, takeaways and giveaways. Believable rather than real: centres
// take the faceoffs (one team's wins are the other's losses), defencemen play more and block more,
// and a player has at least as many shots as goals. Pure and seeded: the demo seeder, its backfill
// and the demo simulator all use it.
import type { TrackedInput } from './stat-catalog';

export interface CountSkater {
  playerId: number;
  teamId: number;
  position: string;
}

export type PlayerCounts = Record<TrackedInput, number | null>;

export interface CountOptions {
  /** seconds in regulation (3 × 20 minutes: 3600) */
  gameSeconds: number;
  /** each team's shots on goal, shared out among its skaters; shots stay empty without it */
  shotsByTeam?: Map<number, number>;
  /** each player's goals: a scorer has at least that many shots */
  goalsBy?: Map<number, number>;
}

export function demoCounts(skaters: CountSkater[], r: () => number, o: CountOptions): Map<number, PlayerCounts> {
  const poisson = (l: number) => {
    const L = Math.exp(-l);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= r();
    } while (p > L && k < 20);
    return k - 1;
  };
  const weighted = <T>(list: T[], w: (x: T) => number): T => {
    const total = list.reduce((n, x) => n + w(x), 0);
    let left = r() * total;
    for (const x of list) {
      left -= w(x);
      if (left <= 0) return x;
    }
    return list[list.length - 1];
  };
  const out = new Map<number, PlayerCounts>();
  const teams = [...new Set(skaters.map(s => s.teamId))];
  // faceoffs: one total for the game, split between the two teams
  const draws = 50 + Math.floor(r() * 17);
  const share = 0.42 + r() * 0.16;
  const winsOf = new Map(teams.map((t, i) => [t, i === 0 ? Math.round(draws * share) : draws - Math.round(draws * share)]));
  for (const teamId of teams) {
    const sk = skaters.filter(s => s.teamId === teamId);
    const d = sk.filter(s => s.position === 'D');
    const f = sk.filter(s => s.position !== 'D');
    for (const s of sk) {
      const isD = s.position === 'D';
      // five skaters on the ice: two defencemen and three forwards at a time
      const pool = isD ? d.length : f.length;
      const toi = pool ? Math.round(((isD ? 2 : 3) * o.gameSeconds / pool) * (0.72 + r() * 0.56)) : null;
      out.set(s.playerId, {
        shots: o.shotsByTeam ? o.goalsBy?.get(s.playerId) ?? 0 : null,
        toiSeconds: toi == null ? null : Math.min(toi, 14_400),
        hits: poisson(isD ? 1.5 : 1.25),
        blocks: poisson(isD ? 1.4 : 0.45),
        faceoffsWon: null,
        faceoffsLost: null,
        takeaways: poisson(0.5),
        giveaways: poisson(isD ? 0.8 : 0.55),
      });
    }
    // shots: the goals first, the rest to the shooters (forwards shoot more)
    const total = o.shotsByTeam?.get(teamId);
    if (total != null && sk.length) {
      let left = Math.max(0, total - sk.reduce((n, s) => n + (out.get(s.playerId)!.shots ?? 0), 0));
      while (left-- > 0) {
        const c = out.get(weighted(sk, s => (s.position === 'D' ? 1.6 : 3)).playerId)!;
        if ((c.shots ?? 0) < 60) c.shots = (c.shots ?? 0) + 1;
      }
    }
    // faceoffs: the centres (or the forwards when nobody is listed at centre), the top line most
    const centres = (sk.some(s => s.position === 'C') ? sk.filter(s => s.position === 'C') : f).slice(0, 4);
    if (!centres.length) continue;
    const weight = (s: CountSkater) => [1, 0.8, 0.55, 0.3][centres.indexOf(s)] ?? 0.3;
    for (const s of centres) Object.assign(out.get(s.playerId)!, { faceoffsWon: 0, faceoffsLost: 0 });
    const wins = winsOf.get(teamId) ?? 0;
    for (let i = 0; i < draws; i++) {
      const c = out.get(weighted(centres, weight).playerId)!;
      if (i < wins) c.faceoffsWon = Math.min(99, (c.faceoffsWon ?? 0) + 1);
      else c.faceoffsLost = Math.min(99, (c.faceoffsLost ?? 0) + 1);
    }
  }
  return out;
}
