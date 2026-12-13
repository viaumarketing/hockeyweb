// Pure helpers for the playoffs page: what a series' state reads as, and how far each team on the
// outside is from a playoff spot.
import type { Plan, Seeded } from '@/lib/hockey/playoffs';
import type { ScheduleGame, TeamLite } from '@/lib/hockey/queries';
import type { StandingsRow, TeamInfo } from '@/lib/hockey/standings';

/** A series as playoffBracket returns it (the fallback pairs have no id, length or winner). */
export interface Series {
  id?: number;
  slot?: number;
  bestOf?: number;
  group?: string | null;
  high: TeamLite | null;
  low: TeamLite | null;
  wins: Record<number, number>;
  games: ScheduleGame[];
  winnerTeamId?: number | null;
}

const label = (t: TeamLite) => t.abbr || t.name;

/** "CED leads 3-1", "Series tied 2-2", "CED wins 4-2", or the first game's date before it starts. */
export function seriesStatus(s: Pick<Series, 'high' | 'low' | 'wins' | 'winnerTeamId' | 'games'>, when?: (g: ScheduleGame) => string): string {
  if (!s.high || !s.low) return s.high || s.low ? 'Bye' : 'To be decided';
  const h = s.wins[s.high.id] ?? 0;
  const l = s.wins[s.low.id] ?? 0;
  const score = `${Math.max(h, l)}-${Math.min(h, l)}`;
  if (s.winnerTeamId) return `${label(s.winnerTeamId === s.high.id ? s.high : s.low)} wins ${score}`;
  if (!h && !l) {
    const first = s.games.find(g => g.status === 'scheduled');
    return first && when ? `Game 1 · ${when(first)}` : 'Not started';
  }
  if (h === l) return `Series tied ${score}`;
  return `${label(h > l ? s.high : s.low)} leads ${score}`;
}

/** The champion, once the last round's only series has a winner. */
export function championOf(rounds: { series: unknown[] }[]): TeamLite | null {
  const last = rounds.at(-1)?.series as Series[] | undefined;
  if (!last || last.length !== 1 || !last[0].winnerTeamId) return null;
  const s = last[0];
  return s.winnerTeamId === s.high?.id ? s.high : s.winnerTeamId === s.low?.id ? s.low : null;
}

export interface Chase {
  team: TeamInfo;
  row: StandingsRow;
  /** points behind the spot (0: level on points, out on a tiebreaker) */
  behind: number;
  /** the spot being chased, as the plan describes it ("2nd in East", "Wild card 2") */
  spot: string;
  /** games the chasing team has in hand on that spot (negative: games played more) */
  inHand: number;
}

/**
 * For each team out of a playoff spot, closest first: the nearest spot it could take and how far back it is.
 * Division places can only be taken inside the team's division; conference places inside its
 * conference; wild cards by any team of the conference not already holding a division place.
 */
export function chasing(plan: Plan): Chase[] {
  const inTeams = plan.groups.flatMap(g => g.teams);
  const { qualify, perGroup } = plan.format;
  const sameConf = (a: TeamInfo, b: TeamInfo) => !a.conference || !b.conference || a.conference === b.conference;
  // division places: the best perGroup qualified teams of each division (by league rank)
  const divisionPlace = new Set<number>();
  if (qualify === 'division' || qualify === 'wildcard') {
    const byDiv = new Map<number | null, Seeded[]>();
    for (const t of inTeams) byDiv.set(t.team.divisionId, [...(byDiv.get(t.team.divisionId) ?? []), t]);
    for (const list of byDiv.values()) list.sort((a, b) => a.rank - b.rank).slice(0, perGroup).forEach(t => divisionPlace.add(t.team.id));
  }
  const lastOf = (pool: Seeded[]) => pool.reduce<Seeded | null>((w, t) => (!w || t.rank > w.rank ? t : w), null);
  return plan.out.map(x => {
    const pools: Seeded[][] = [];
    if (qualify === 'division' || qualify === 'wildcard') pools.push(inTeams.filter(t => divisionPlace.has(t.team.id) && t.team.divisionId === x.team.divisionId));
    if (qualify === 'wildcard') pools.push(inTeams.filter(t => !divisionPlace.has(t.team.id) && sameConf(t.team, x.team)));
    if (qualify === 'conference') pools.push(inTeams.filter(t => sameConf(t.team, x.team)));
    if (qualify === 'league') pools.push(inTeams);
    let best: Chase | null = null;
    for (const pool of pools) {
      const last = lastOf(pool);
      if (!last) continue;
      const c: Chase = { team: x.team, row: x.row, behind: Math.max(0, last.row.pts - x.row.pts), spot: last.how, inHand: last.row.gp - x.row.gp };
      if (!best || c.behind < best.behind || (c.behind === best.behind && c.inHand > best.inHand)) best = c;
    }
    return best;
  }).filter((c): c is Chase => !!c)
    // closest first; then the team with more games in hand
    .sort((a, b) => a.behind - b.behind || b.inHand - a.inHand || a.row.rank - b.row.rank);
}
