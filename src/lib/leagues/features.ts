// What a league's site has to show, for its menu: playoffs this season, video (when its plan has it), roster moves.
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { cameras, games, rosterMoves, trades, videos } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';

export function leagueFeatures(leagueId: number, seasonId: number | null): Promise<{ hasPlayoffs: boolean; hasVideo: boolean; hasMoves: boolean }> {
  return cached(`features:${leagueId}:${seasonId}`, [scopes.league(leagueId)], async () => {
    const { leagueHas } = await import('@/lib/billing/standing');
    const [[p], [c], [v], [m], [t], videoInPlan] = await Promise.all([
      seasonId
        ? db.select({ n: sql<number>`count(*)::int` }).from(games).where(and(eq(games.seasonId, seasonId), eq(games.gameType, 'playoff')))
        : Promise.resolve([{ n: 0 }]),
      db.select({ n: sql<number>`count(*)::int` }).from(cameras).where(eq(cameras.leagueId, leagueId)),
      db.select({ n: sql<number>`count(*)::int` }).from(videos).where(and(eq(videos.leagueId, leagueId), eq(videos.hidden, false))),
      db.select({ n: sql<number>`1` }).from(rosterMoves).where(eq(rosterMoves.leagueId, leagueId)).limit(1),
      db.select({ n: sql<number>`1` }).from(trades).where(and(eq(trades.leagueId, leagueId), eq(trades.status, 'approved'))).limit(1),
      leagueHas(leagueId, 'video'),
    ]);
    return { hasPlayoffs: p.n > 0, hasVideo: videoInPlan && (c.n > 0 || v.n > 0), hasMoves: !!m || !!t };
  });
}
