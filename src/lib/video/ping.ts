// What a watch-time report can count toward: a game of a league whose video is playing (live) or
// whose replay is up. Without this, someone with a pass could credit watch time to games (and
// leagues) that have no video at all.
import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { games, leagues } from '@/db/schema';
import { cached } from '@/lib/cache';
import type { LeagueRow } from '@/lib/leagues';
import { videoScope, videoStates, type GameRow, type VideoStateKind } from './state';

/** The video states a report of each kind may come from. */
export const REPORTABLE: Record<'live' | 'replay', VideoStateKind[]> = {
  // a report sent as the game ends or the camera drops still counts
  live: ['live', 'pregame', 'waiting', 'saving', 'replay'],
  replay: ['replay'],
};

export async function pingTarget(gameId: number, kind: 'live' | 'replay'): Promise<{ game: GameRow; league: LeagueRow } | null> {
  const [row] = await db.select({ game: games, league: leagues }).from(games)
    .innerJoin(leagues, eq(leagues.id, games.leagueId)).where(eq(games.id, gameId)).limit(1);
  if (!row) return null;
  // worked out at most every 30 seconds per game (every viewer reports every 30 seconds)
  const state = await cached(`video:ping:${gameId}`, [videoScope(row.league.id)], async () =>
    (await videoStates(row.league, [row.game])).get(gameId)?.state ?? null, 30_000);
  return state && REPORTABLE[kind].includes(state) ? row : null;
}
