// How often a league's penalty lengths and infractions were called: a length or infraction on
// recorded penalties stays (it can be turned off), an unused one can be deleted.
import 'server-only';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameEvents } from '@/db/schema';

export async function penaltyUsage(leagueId: number, classIds: number[]): Promise<{ classes: Map<number, number>; types: Map<string, number> }> {
  const [byClass, byType] = await Promise.all([
    classIds.length
      ? db.select({ id: gameEvents.penaltyClassId, n: count() }).from(gameEvents)
        .where(and(eq(gameEvents.leagueId, leagueId), inArray(gameEvents.penaltyClassId, classIds))).groupBy(gameEvents.penaltyClassId)
      : Promise.resolve([] as { id: number | null; n: number }[]),
    db.select({ name: sql<string>`lower(${gameEvents.infraction})`, n: count() }).from(gameEvents)
      .where(and(eq(gameEvents.leagueId, leagueId), eq(gameEvents.type, 'penalty'))).groupBy(sql`lower(${gameEvents.infraction})`),
  ]);
  return {
    classes: new Map(byClass.filter(r => r.id != null).map(r => [r.id as number, r.n])),
    types: new Map(byType.filter(r => r.name).map(r => [r.name, r.n])),
  };
}
