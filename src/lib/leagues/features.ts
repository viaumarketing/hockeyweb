// What a league's site has to show, for its menu: playoffs this season, video.
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { cameras, games, videos } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';

export function leagueFeatures(leagueId: number, seasonId: number | null): Promise<{ hasPlayoffs: boolean; hasVideo: boolean }> {
  return cached(`features:${leagueId}:${seasonId}`, [scopes.league(leagueId)], async () => {
    const [[p], [c], [v]] = await Promise.all([
      seasonId
        ? db.select({ n: sql<number>`count(*)::int` }).from(games).where(and(eq(games.seasonId, seasonId), eq(games.gameType, 'playoff')))
        : Promise.resolve([{ n: 0 }]),
      db.select({ n: sql<number>`count(*)::int` }).from(cameras).where(eq(cameras.leagueId, leagueId)),
      db.select({ n: sql<number>`count(*)::int` }).from(videos).where(and(eq(videos.leagueId, leagueId), eq(videos.hidden, false))),
    ]);
    return { hasPlayoffs: p.n > 0, hasVideo: c.n > 0 || v.n > 0 };
  });
}
