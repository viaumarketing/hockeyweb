// Playoff series as the office runs them: wins, winners, what a series card says, the next
// round's matchups and the dates of a series' games. Pure functions: playoffs.ts saves them.
import { addDays, todayIn } from '@/lib/dates';
import { homeIsHigh, type Format } from '@/lib/hockey/playoffs';

export interface SeriesLite {
  id: number;
  round: number;
  slot: number;
  groupName: string | null;
  bestOf: number;
  highTeamId: number | null;
  lowTeamId: number | null;
}

export interface SeriesGameLite {
  seriesId: number | null;
  homeTeamId: number;
  awayTeamId: number;
  homeScore: number;
  awayScore: number;
  status: string;
}

/** Wins so far in a series, by team. */
export function seriesWins(s: SeriesLite, games: SeriesGameLite[]): Record<number, number> {
  const wins: Record<number, number> = {};
  if (s.highTeamId) wins[s.highTeamId] = 0;
  if (s.lowTeamId) wins[s.lowTeamId] = 0;
  for (const g of games) {
    if (g.seriesId !== s.id || g.status !== 'final' || g.homeScore === g.awayScore) continue;
    const w = g.homeScore > g.awayScore ? g.homeTeamId : g.awayTeamId;
    if (w in wins) wins[w]++;
  }
  return wins;
}

/** The team that won the series (a bye: the high seed), or null. */
export function seriesWinner(s: SeriesLite, games: SeriesGameLite[]): number | null {
  if (s.highTeamId && !s.lowTeamId) return s.highTeamId;
  const need = Math.ceil(s.bestOf / 2);
  const wins = seriesWins(s, games);
  for (const [team, n] of Object.entries(wins)) if (n >= need) return Number(team);
  return null;
}

/** "Bears win 4–2", "Series tied 1–1", "Bears lead 2–1", "Bye to the next round", "Best of 7". */
export function seriesStatus(s: SeriesLite, games: SeriesGameLite[], name: (teamId: number) => string): string {
  if (s.highTeamId && !s.lowTeamId) return 'Bye to the next round';
  if (!s.highTeamId || !s.lowTeamId) return `Best of ${s.bestOf}`;
  const wins = seriesWins(s, games);
  const h = wins[s.highTeamId] ?? 0;
  const l = wins[s.lowTeamId] ?? 0;
  const winner = seriesWinner(s, games);
  if (winner) return `${name(winner)} win ${Math.max(h, l)}–${Math.min(h, l)}`;
  if (!h && !l) return `Best of ${s.bestOf}`;
  if (h === l) return `Series tied ${h}–${l}`;
  const leader = h > l ? s.highTeamId : s.lowTeamId;
  return `${name(leader)} lead ${Math.max(h, l)}–${Math.min(h, l)}`;
}

/** A team still in the playoffs, with what decides home ice. */
export interface Entrant {
  teamId: number;
  /** seed inside its playoff group */
  seed: number;
  /** regular-season rank in the league */
  rank: number;
  group: string | null;
}

/** Is a the higher seed? Same group: the lower seed number. Otherwise the better regular season. */
export function isBetter(a: Entrant, b: Entrant): boolean {
  if ((a.group || '') === (b.group || '') && a.seed !== b.seed) return a.seed < b.seed;
  return a.rank < b.rank;
}

export interface Matchup {
  slot: number;
  group: string | null;
  high: Entrant;
  low: Entrant | null;
}

/**
 * The next round from the last one's winners (in slot order). Without reseeding, the winners of
 * slots 1 and 2 meet, 3 and 4... (the bracket as drawn). With reseeding, inside each group that
 * still has more than one team (then across the whole field) the best seed left plays the
 * lowest; an odd team out (the best) gets a bye.
 */
export function nextMatchups(winners: { slot: number; group: string | null; entrant: Entrant }[], reseed: boolean): Matchup[] {
  const sorted = [...winners].sort((a, b) => a.slot - b.slot);
  if (sorted.length < 2) return [];
  const pair = (a: Entrant, b: Entrant | null) => (!b ? [a, null] as const : isBetter(a, b) ? [a, b] as const : [b, a] as const);
  if (!reseed) {
    const bySlot = new Map<number, typeof sorted>();
    for (const w of sorted) {
      const k = Math.ceil(w.slot / 2);
      bySlot.set(k, [...(bySlot.get(k) || []), w]);
    }
    const out: Matchup[] = [];
    for (const [slot, list] of [...bySlot].sort((a, b) => a[0] - b[0])) {
      const [high, low] = pair(list[0].entrant, list[1]?.entrant ?? null);
      const group = list.length === 2 && list[0].group && list[0].group === list[1].group ? list[0].group : list.length === 1 ? list[0].group : null;
      out.push({ slot, group, high, low });
    }
    return out;
  }
  // reseeding: groups that still have more than one team play inside the group
  const groups = new Map<string, typeof sorted>();
  for (const w of sorted) {
    const k = w.group || '';
    groups.set(k, [...(groups.get(k) || []), w]);
  }
  const inGroups = [...groups.entries()].some(([k, list]) => k && list.length > 1);
  const pools: { group: string | null; list: Entrant[] }[] = inGroups
    ? [...groups.entries()].map(([k, list]) => ({ group: k || null, list: list.map(w => w.entrant) }))
    : [{ group: null, list: sorted.map(w => w.entrant) }];
  const out: Matchup[] = [];
  let slot = 1;
  for (const pool of pools) {
    const best = [...pool.list].sort((a, b) => (isBetter(a, b) ? -1 : isBetter(b, a) ? 1 : 0));
    if (best.length % 2) out.push({ slot: slot++, group: pool.group, high: best.shift()!, low: null });
    while (best.length) {
      const high = best.shift()!;
      const low = best.pop()!;
      out.push({ slot: slot++, group: pool.group, high, low });
    }
  }
  return out;
}

export interface ScheduleOptions {
  /** the first game's date */
  startDate: string;
  /** days between games (1-14) */
  gap: number;
  /** puck drop (HH:MM) */
  time: string | null;
}

export interface PlannedGame {
  n: number;
  date: string;
  time: string | null;
  homeTeamId: number;
  awayTeamId: number;
}

/** A series' games: G1 to G<bestOf>, home ice by the league's pattern. */
export function seriesGames(high: number, low: number, bestOf: number, pattern: Format['home'], o: ScheduleOptions, from = 1): PlannedGame[] {
  const out: PlannedGame[] = [];
  for (let n = from; n <= bestOf; n++) {
    const hi = homeIsHigh(pattern, bestOf, n);
    out.push({ n, date: addDays(o.startDate, (n - from) * o.gap), time: o.time, homeTeamId: hi ? high : low, awayTeamId: hi ? low : high });
  }
  return out;
}

/** When the next round can start: two days after the last game so far, never before today. */
export function suggestedStart(lastGameDate: string | null, timezone: string, now: Date | number = Date.now()): string {
  const today = todayIn(timezone, now);
  if (!lastGameDate) return today;
  const d = addDays(lastGameDate, 2);
  return d < today ? today : d;
}

/** The number in a series game's "G5". */
export const gameNo = (gameNumber: string | null | undefined): number => Number.parseInt(String(gameNumber || '').replace(/\D/g, ''), 10) || 0;
