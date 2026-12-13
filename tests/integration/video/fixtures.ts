// A small league for the video tests: two rinks, two teams, games, people and passes.
import { db } from '@/db';
import { cameras, games, packages, purchases, seasons, teams, users, venues, videos } from '@/db/schema';
import type { VideoAccess } from '@/db/schema/types';
import type { Membership, Viewer } from '@/lib/auth/permissions';
import { addDays, todayIn, zonedToUtc } from '@/lib/dates';
import { getLeagueById, type League } from '@/lib/leagues';
import { leagues } from '@/db/schema';

let seq = 0;
export const TZ = 'America/Toronto';

export interface Fx {
  league: League;
  seasonId: number;
  homeVenue: number;
  awayVenue: number;
  home: number;
  away: number;
}

export async function makeLeague(access: VideoAccess = 'package'): Promise<Fx> {
  const n = ++seq;
  const [l] = await db.insert(leagues).values({
    slug: `vt${n}-${Math.random().toString(36).slice(2, 7)}`, name: `Video Test League ${n}`, abbreviation: `VT${n}`, timezone: TZ,
    settings: { video: { access, gamePass: { enabled: true, amount: 799, currency: 'cad' } } },
  }).returning();
  const [s] = await db.insert(seasons).values({ leagueId: l.id, name: '2026-27', isCurrent: true }).returning();
  const [v1] = await db.insert(venues).values({ leagueId: l.id, name: 'North Arena' }).returning();
  const [v2] = await db.insert(venues).values({ leagueId: l.id, name: 'South Arena' }).returning();
  const [t1] = await db.insert(teams).values({ leagueId: l.id, slug: 'north', city: 'North', name: 'Bears', abbr: 'NOR', homeVenueId: v1.id }).returning();
  const [t2] = await db.insert(teams).values({ leagueId: l.id, slug: 'south', city: 'South', name: 'Wolves', abbr: 'SOU', homeVenueId: v2.id }).returning();
  const league = await getLeagueById(l.id);
  return { league: league!, seasonId: s.id, homeVenue: v1.id, awayVenue: v2.id, home: t1.id, away: t2.id };
}

/** A game `dayOffset` days from today (in the league's zone) at `time`. */
export async function makeGame(fx: Fx, o: {
  status?: string; dayOffset?: number; time?: string; venueId?: number | null; cameraId?: number | null; freeVideo?: boolean;
  officialAt?: Date | null; home?: number; away?: number;
} = {}) {
  const date = addDays(todayIn(TZ), o.dayOffset ?? 0);
  const time = o.time ?? '19:00';
  const [g] = await db.insert(games).values({
    leagueId: fx.league.id, seasonId: fx.seasonId, date, time, startsAt: zonedToUtc(date, time, TZ),
    homeTeamId: o.home ?? fx.home, awayTeamId: o.away ?? fx.away, venueId: o.venueId === undefined ? fx.homeVenue : o.venueId,
    cameraId: o.cameraId ?? null, status: o.status ?? 'scheduled', freeVideo: o.freeVideo ?? false, officialAt: o.officialAt ?? null,
  }).returning();
  return g;
}

/** A game whose puck drop is `minutesAgo` minutes ago (negative: in the future). */
export async function makeGameAt(fx: Fx, minutesAgo: number, o: Parameters<typeof makeGame>[1] = {}) {
  const start = new Date(Date.now() - minutesAgo * 60_000);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(start).reduce<Record<string, string>>((a, p) => ({ ...a, [p.type]: p.value }), {});
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const [g] = await db.insert(games).values({
    leagueId: fx.league.id, seasonId: fx.seasonId, date, time: `${parts.hour}:${parts.minute}`, startsAt: start,
    homeTeamId: o.home ?? fx.home, awayTeamId: o.away ?? fx.away, venueId: o.venueId === undefined ? fx.homeVenue : o.venueId,
    cameraId: o.cameraId ?? null, status: o.status ?? 'scheduled', freeVideo: o.freeVideo ?? false, officialAt: o.officialAt ?? null,
  }).returning();
  return g;
}

export async function makeCamera(fx: Fx, o: { provider?: 'demo' | 'cloudflare' | 'none'; venueId?: number | null; inputId?: string; state?: 'on' | 'off'; name?: string } = {}) {
  const provider = o.provider ?? 'demo';
  const [c] = await db.insert(cameras).values({
    leagueId: fx.league.id, venueId: o.venueId === undefined ? fx.homeVenue : o.venueId, name: o.name ?? 'Centre ice', provider,
    inputId: o.inputId ?? (provider === 'none' ? null : `${provider}-${++seq}`), state: o.state ?? 'off', stateAt: new Date(),
    ingest: provider === 'cloudflare' ? { rtmpsUrl: 'rtmps://live.example/live/', streamKey: 'sk-secret' } : null,
  }).returning();
  return c;
}

export async function makeVideo(fx: Fx, o: { gameId: number | null; cameraId?: number | null; provider?: string; status?: string; hidden?: boolean; startedAt?: Date; durationSec?: number }) {
  const [v] = await db.insert(videos).values({
    leagueId: fx.league.id, provider: o.provider ?? 'demo', videoId: `v-${++seq}-${Math.random().toString(36).slice(2, 8)}`,
    cameraId: o.cameraId ?? null, gameId: o.gameId, matched: o.gameId ? 'auto' : null, status: o.status ?? 'ready',
    hidden: o.hidden ?? false, startedAt: o.startedAt ?? new Date(), durationSec: o.durationSec ?? 7200,
  }).returning();
  return v;
}

export async function makeUser(name = 'Fan'): Promise<{ id: number; email: string }> {
  const email = `u${++seq}-${Math.random().toString(36).slice(2, 7)}@example.com`;
  const [u] = await db.insert(users).values({ email, name }).returning({ id: users.id, email: users.email });
  return u;
}

export function viewerOf(u: { id: number; email: string }, memberships: Membership[] = []): Viewer {
  return { id: u.id, email: u.email, name: null, platformRole: null, emailVerified: true, twoStepOn: false, memberships, impersonatorId: null };
}

/** A package on sale covering every league (live and replays), bought by `userId`. */
export async function givePass(userId: number, o: { status?: string; accessUntil?: Date | null; features?: ('live' | 'replays')[] } = {}) {
  const [p] = await db.insert(packages).values({
    slug: `all-${++seq}`, name: 'All-Access', status: 'active', scope: 'all', features: o.features ?? ['live', 'replays'],
  }).returning();
  const [b] = await db.insert(purchases).values({
    userId, email: 'buyer@example.com', kind: 'subscription', status: o.status ?? 'active', source: 'demo', packageId: p.id,
    label: 'All-Access · Monthly', accessUntil: o.accessUntil ?? null,
  }).returning();
  return b;
}

export async function giveGamePass(userId: number, leagueId: number, gameId: number) {
  const [b] = await db.insert(purchases).values({
    userId, email: 'buyer@example.com', kind: 'game_pass', status: 'active', source: 'demo', leagueId, gameId, label: 'Game pass',
  }).returning();
  return b;
}
