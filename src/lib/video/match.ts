// Which game a recording shows, and when games start and end. Pure functions, tested on their own.
import { zonedToUtc } from '@/lib/dates';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export interface TimedGame {
  id: number;
  status: string;
  date: string;
  time: string | null;
  startsAt: Date | null;
  /** when it was made final (or last saved, for older games) */
  officialAt?: Date | null;
  updatedAt?: Date | null;
}

/** Puck drop, in ms. A game without a time is taken to start at 7 PM. */
export function puckDrop(g: Pick<TimedGame, 'startsAt' | 'date' | 'time'>, tz: string): number {
  if (g.startsAt) return g.startsAt.getTime();
  return zonedToUtc(g.date, g.time || '19:00', tz).getTime();
}

/** When a game ended: a final game when it was made final (30 min to 4½ h after puck drop); else 3½ h after. */
export function gameEnd(g: TimedGame, tz: string): number {
  const start = puckDrop(g, tz);
  const saved = g.status === 'final' ? (g.officialAt ?? g.updatedAt)?.getTime() : undefined;
  if (saved && Number.isFinite(saved)) return Math.min(Math.max(saved, start + 30 * MIN), start + 4.5 * HOUR);
  return start + 3.5 * HOUR;
}

export interface MatchCandidate {
  id: number;
  status: string;
  start: number;
  end: number;
}

/**
 * The game a broadcast that began at `at` shows: one under way then, else the next to start
 * (within 3 hours: the warm-up), else one that just ended (within 3 hours). With `inProgress`
 * (the broadcast is still going) a single live game wins outright. Null when none is close.
 */
export function pickGame(candidates: MatchCandidate[], at: number, inProgress = false): number | null {
  if (inProgress) {
    const live = candidates.filter(g => g.status === 'live');
    if (live.length === 1) return live[0].id;
  }
  let best: number | null = null;
  let bestScore = Infinity;
  for (const g of candidates) {
    if (g.status === 'cancelled' || g.status === 'postponed') continue;
    let score: number;
    if (at >= g.start && at <= g.end + 5 * MIN) score = (at - g.start) / DAY; // during the game
    else if (at < g.start && g.start - at <= 3 * HOUR) score = 1 + (g.start - at) / HOUR; // before: the warm-up
    else if (at > g.end && at - g.end <= 3 * HOUR) score = 5 + (at - g.end) / HOUR; // after it ended
    else continue;
    if (score < bestScore) {
      best = g.id;
      bestScore = score;
    }
  }
  return best;
}

export const toCandidate = (g: TimedGame, tz: string): MatchCandidate => ({ id: g.id, status: g.status, start: puckDrop(g, tz), end: gameEnd(g, tz) });
