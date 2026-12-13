// Demo data for the video module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
//
// The core demo puts one demo camera at the first team's rink, with replays of the latest games
// and the live game being recorded. This adds: a demo camera at every other team's rink, and the
// replays of every demo camera's past games; in the first league, a camera still waiting for
// Cloudflare Stream and a recording that matched no game (to try the office's tools); and some
// watch time.
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import { cameras, games, leagues, purchases, teams, venues, videos, videoViews } from '@/db/schema';
import { zonedToUtc } from '@/lib/dates';
import type { DemoContext } from '../context';

const MIN = 60_000;

export async function seed(ctx: DemoContext): Promise<void> {
  const { tx, random } = ctx;
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  const [fanPass] = await tx.select({ id: purchases.id }).from(purchases)
    .where(and(eq(purchases.userId, ctx.users.fanId), isNotNull(purchases.packageId))).orderBy(asc(purchases.id)).limit(1);

  for (const [li, leagueId] of ctx.leagueIds.entries()) {
    const [league] = await tx.select({ slug: leagues.slug, timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, leagueId));
    if (!league) continue;
    const teamRows = await tx.select({ id: teams.id, homeVenueId: teams.homeVenueId }).from(teams)
      .where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.sortOrder), asc(teams.id));
    const venueRows = await tx.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, leagueId));
    const existing = await tx.select().from(cameras).where(eq(cameras.leagueId, leagueId)).orderBy(asc(cameras.id));
    const covered = new Set(existing.map(c => c.venueId));
    const venueName = (id: number | null) => venueRows.find(v => v.id === id)?.name ?? 'Arena';

    // a demo camera at every other team's rink
    const added: { id: number; venueId: number }[] = [];
    for (const [ti, t] of teamRows.entries()) {
      if (ti === 0 || ti % 2 !== 0 || !t.homeVenueId || covered.has(t.homeVenueId)) continue;
      const [cam] = await tx.insert(cameras).values({
        leagueId, venueId: t.homeVenueId, name: `${venueName(t.homeVenueId)} – Centre ice`, provider: 'demo',
        inputId: `demo-${league.slug}-${t.homeVenueId}`, state: 'off', stateAt: new Date(Date.now() - int(2, 9) * 86_400_000),
      }).returning({ id: cameras.id });
      covered.add(t.homeVenueId);
      added.push({ id: cam.id, venueId: t.homeVenueId });
    }

    const demoCams = [
      ...existing.filter(c => c.provider === 'demo' && c.venueId).map(c => ({ id: c.id, venueId: c.venueId! })),
      ...added,
    ];
    const startOf = (g: { startsAt: Date | null; date: string; time: string | null }) =>
      (g.startsAt ?? zonedToUtc(g.date, g.time ?? '19:00', league.timezone)).getTime() - 15 * MIN;

    // the core demo's replays: recorded when their games were played, by the camera at their rink
    const core = await tx.select({
      id: videos.id, cameraId: videos.cameraId, durationSec: videos.durationSec,
      venueId: games.venueId, startsAt: games.startsAt, date: games.date, time: games.time,
    }).from(videos).innerJoin(games, eq(games.id, videos.gameId))
      .where(and(eq(videos.leagueId, leagueId), eq(videos.status, 'ready')));
    for (const v of core) {
      const start = startOf(v);
      await tx.update(videos).set({
        cameraId: demoCams.find(a => a.venueId === v.venueId)?.id ?? v.cameraId,
        startedAt: new Date(start), readyAt: new Date(start + (v.durationSec ?? 7200) * 1000 + 6 * MIN),
      }).where(eq(videos.id, v.id));
    }

    // every demo camera's other past games become replays
    if (demoCams.length) {
      const finals = await tx.select().from(games).where(and(
        eq(games.leagueId, leagueId), eq(games.status, 'final'), inArray(games.venueId, demoCams.map(a => a.venueId)),
      )).orderBy(asc(games.date), asc(games.id));
      const have = new Set((await tx.select({ gameId: videos.gameId }).from(videos)
        .where(and(eq(videos.leagueId, leagueId), isNotNull(videos.gameId)))).map(v => v.gameId));
      for (const g of finals) {
        if (have.has(g.id)) continue;
        const cam = demoCams.find(a => a.venueId === g.venueId)!;
        const start = startOf(g);
        const durationSec = 7200 + int(0, 1500);
        await tx.insert(videos).values({
          leagueId, provider: 'demo', videoId: `sample-${g.id}`, cameraId: cam.id, gameId: g.id, matched: 'auto', status: 'ready',
          durationSec, startedAt: new Date(start), readyAt: new Date(start + durationSec * 1000 + 6 * MIN),
        }).onConflictDoNothing();
      }
    }

    if (li === 0) {
      // a camera added before the platform connected Cloudflare Stream
      const second = teamRows[1]?.homeVenueId ?? null;
      if (second && !covered.has(second)) {
        await tx.insert(cameras).values({ leagueId, venueId: second, name: `${venueName(second)} – Press box`, provider: 'none', state: 'off' });
      }
      // a broadcast far from any game (a practice), waiting for the office to choose its game
      const first = existing[0];
      if (first) {
        const at = new Date(Date.now() - 3 * 86_400_000 - 5 * 3600_000);
        await tx.insert(videos).values({
          leagueId, provider: 'demo', videoId: `practice-${league.slug}`, cameraId: first.id, gameId: null, status: 'ready',
          durationSec: 52 * 60 + int(0, 300), startedAt: at, readyAt: new Date(at.getTime() + 60 * MIN),
        }).onConflictDoNothing();
      }
    }

    // watch time: the fan (All-Access) and the league's staff watching recent games
    const watched = await tx.select({ gameId: videos.gameId, durationSec: videos.durationSec }).from(videos)
      .where(and(eq(videos.leagueId, leagueId), eq(videos.status, 'ready'), isNotNull(videos.gameId)))
      .orderBy(asc(videos.startedAt), asc(videos.id));
    const recent = watched.slice(-14);
    for (const [n, v] of recent.entries()) {
      const staff = n % 5 === 4;
      const userId = staff ? (li < 2 ? ctx.users.leagueAdminId : ctx.users.ownerId) : ctx.users.fanId;
      const seconds = Math.min(v.durationSec ?? 7200, int(8, 95) * 60);
      const startedAt = new Date(Date.now() - int(1, 24) * 86_400_000 - int(0, 600) * MIN);
      await tx.insert(videoViews).values({
        id: `demo-${league.slug}-${n}`, userId, leagueId, gameId: v.gameId, purchaseId: staff ? null : fanPass?.id ?? null,
        kind: n % 3 === 0 ? 'live' : 'replay', seconds, startedAt, lastPingAt: new Date(startedAt.getTime() + seconds * 1000),
      }).onConflictDoNothing();
    }
  }
}
