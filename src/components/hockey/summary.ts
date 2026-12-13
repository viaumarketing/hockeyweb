// The small, serialisable view of a game that score cards and strips show (and that live updates
// change in the browser).
import type { ScheduleGame } from '@/lib/hockey/queries';

export interface CardTeam {
  id: number;
  slug: string;
  name: string;
  city: string | null;
  abbr: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  logoKey: string | null;
}

export interface GameSummary {
  id: number;
  leagueId: number;
  href: string;
  date: string;
  time: string | null;
  startsAt: number | null;
  status: string;
  gameType: string;
  gameNumber: string | null;
  ifNecessary: boolean;
  period: number;
  intermission: boolean;
  clockMode: string;
  clockRemainingMs: number | null;
  clockRunning: boolean;
  clockStartedAt: number | null;
  homeScore: number;
  awayScore: number;
  finalType: string | null;
  regulation: number;
  home: CardTeam;
  away: CardTeam;
  /** e.g. the league's short name, on cross-league lists */
  leagueLabel?: string | null;
  hasVideo?: boolean;
}

export function toSummary(g: ScheduleGame, href: string, regulation = 3, extra: Partial<GameSummary> = {}): GameSummary {
  return {
    id: g.id, leagueId: g.leagueId, href, date: g.date, time: g.time ? g.time.slice(0, 5) : null,
    startsAt: g.startsAt ? g.startsAt.getTime() : null, status: g.status, gameType: g.gameType, gameNumber: g.gameNumber,
    ifNecessary: g.ifNecessary, period: g.period, intermission: g.intermission, clockMode: g.clockMode,
    clockRemainingMs: g.clockRemainingMs, clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
    homeScore: g.homeScore, awayScore: g.awayScore, finalType: g.finalType, regulation,
    home: { ...g.home }, away: { ...g.away }, ...extra,
  };
}

/** Apply a live update (from /api/live) to a summary. */
export function applyTicker(s: GameSummary, d: Record<string, unknown>): GameSummary {
  if (d.id !== s.id) return s;
  const pick = <K extends keyof GameSummary>(k: K): GameSummary[K] => (k in d ? (d[k] as GameSummary[K]) : s[k]);
  return {
    ...s,
    status: pick('status'), period: pick('period'), intermission: pick('intermission'), clockMode: pick('clockMode'),
    clockRemainingMs: pick('clockRemainingMs'), clockRunning: pick('clockRunning'), clockStartedAt: pick('clockStartedAt'),
    homeScore: pick('homeScore'), awayScore: pick('awayScore'), finalType: pick('finalType'),
  };
}
