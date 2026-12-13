// Affiliate (AP) players: a team can call up a player for a few games a season, up to the
// league's limit (settings.apGameLimit). A game counts once the player dressed for that team in a
// live or final game of the season.
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Executor } from '@/db';
import { gameLineups, games, rosterEntries } from '@/db/schema';

/** `${teamId}:${playerId}` → games played as an AP for that team this season. */
export async function apGamesPlayed(ex: Executor, o: { seasonId: number; teamIds: number[]; excludeGameId?: number }): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!o.teamIds.length) return out;
  const rows = await ex.select({ teamId: rosterEntries.teamId, playerId: rosterEntries.playerId, n: sql<number>`count(distinct ${games.id})::int` })
    .from(rosterEntries)
    .innerJoin(gameLineups, and(eq(gameLineups.playerId, rosterEntries.playerId), eq(gameLineups.teamId, rosterEntries.teamId)))
    .innerJoin(games, eq(games.id, gameLineups.gameId))
    .where(and(
      eq(rosterEntries.seasonId, o.seasonId), eq(rosterEntries.status, 'ap'), inArray(rosterEntries.teamId, o.teamIds),
      eq(games.seasonId, o.seasonId), inArray(games.status, ['live', 'final']),
      o.excludeGameId ? ne(games.id, o.excludeGameId) : undefined,
    ))
    .groupBy(rosterEntries.teamId, rosterEntries.playerId);
  for (const r of rows) out.set(`${r.teamId}:${r.playerId}`, r.n);
  return out;
}

/** "3 of 5 AP games", "3 AP games" (no limit). */
export function apGamesText(n: number, limit: number | null): string {
  return limit ? `${n} of ${limit} AP games` : `${n} AP ${n === 1 ? 'game' : 'games'}`;
}
