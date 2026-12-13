// What open pages hear about. Every save that changes a game calls publishGame() after its
// transaction commits; scoreboards update from the message itself, and game pages fetch the
// details again. Topics:
//   game:<id>     one game's page and the scorekeeper consoles on it
//   league:<id>   a league's scoreboards (its site's score strip, schedule, team pages)
//   live          every league's live games (the platform's "live now")
//   draft:<id>    a draft board
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { games } from '@/db/schema';
import { bus } from './bus';

export interface LiveMessage {
  topics: string[];
  event: string;
  data: Record<string, unknown>;
}

export const TOPIC_RE = /^(game|league|draft|team):\d{1,10}$|^live$/;

export function publish(topics: string[], event: string, data: Record<string, unknown>): Promise<void> {
  return bus.publish('hw_live', { topics, event, data } satisfies LiveMessage);
}

/** The part of a game a scoreboard shows. */
export type GameTicker = {
  id: number;
  leagueId: number;
  status: string;
  period: number;
  intermission: boolean;
  clockMode: string;
  clockRemainingMs: number | null;
  clockRunning: boolean;
  clockStartedAt: number | null;
  homeScore: number;
  awayScore: number;
  finalType: string | null;
  version: number;
  /** what changed: 'score' | 'clock' | 'event' | 'status' | 'edit' */
  change?: string;
};

export function tickerOf(g: typeof games.$inferSelect): GameTicker {
  return {
    id: g.id,
    leagueId: g.leagueId,
    status: g.status,
    period: g.period ?? 0,
    intermission: !!g.intermission,
    clockMode: g.clockMode,
    clockRemainingMs: g.clockRemainingMs,
    clockRunning: !!g.clockRunning,
    clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
    homeScore: g.homeScore ?? 0,
    awayScore: g.awayScore ?? 0,
    finalType: g.finalType,
    version: g.version,
  };
}

/** Tell open pages that a game changed. Call after the change is committed. */
export async function publishGame(gameId: number, change = 'edit', extra: Record<string, unknown> = {}): Promise<void> {
  const [g] = await db.select().from(games).where(eq(games.id, gameId)).limit(1);
  if (!g) return;
  const topics = [`game:${g.id}`, `league:${g.leagueId}`, `team:${g.homeTeamId}`, `team:${g.awayTeamId}`];
  if (g.status === 'live' || change === 'status') topics.push('live');
  await publish(topics, 'game', { ...tickerOf(g), change, ...extra });
}

export function publishDraft(draftId: number, leagueId: number, data: Record<string, unknown> = {}): Promise<void> {
  return publish([`draft:${draftId}`, `league:${leagueId}`], 'draft', { draftId, ...data });
}
