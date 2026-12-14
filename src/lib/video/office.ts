// The league office's video work: who can watch, cameras, and recordings (which game each one
// shows, hiding or deleting one). Every write is made as the person (the change history).
import 'server-only';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { cameras, games, leagues, teams, venues, videos, videoViews } from '@/db/schema';
import type { VideoAccess } from '@/db/schema/types';
import { isLeagueAdmin, managedTeamIds, roleLabel, type Viewer } from '@/lib/auth/permissions';
import { invalidateLeague } from '@/lib/cache';
import { addDays, localParts, todayIn } from '@/lib/dates';
import * as cfApi from './cloudflare';
import type { CameraSource } from './sources';
import { announceVideo, cameraGames, type CameraRow, type GameRow, type VideoRow } from './state';

export function videoActor(viewer: Viewer, leagueId: number, via: string, ip?: string | null): Actor {
  return { userId: viewer.id, name: viewer.name || viewer.email, role: roleLabel(viewer, leagueId), leagueId, via, ip: ip ?? null };
}

/**
 * A camera's setup (its stream key among it): the league's admins, and the managers of the teams
 * whose home rink it is, who often run the camera. Changing it is the admins'.
 */
export async function canSeeCamera(viewer: Viewer | null, cam: Pick<CameraRow, 'leagueId' | 'venueId'>): Promise<boolean> {
  if (!viewer) return false;
  if (isLeagueAdmin(viewer, cam.leagueId)) return true;
  const mine = managedTeamIds(viewer, cam.leagueId);
  if (!mine.length || !cam.venueId) return false;
  const [row] = await db.select({ n: count() }).from(teams)
    .where(and(eq(teams.leagueId, cam.leagueId), inArray(teams.id, mine), eq(teams.homeVenueId, cam.venueId)));
  return (row?.n ?? 0) > 0;
}

/** A camera of this league (never another league's). */
export async function leagueCamera(leagueId: number, id: number): Promise<CameraRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [c] = await db.select().from(cameras).where(and(eq(cameras.id, id), eq(cameras.leagueId, leagueId))).limit(1);
  return c ?? null;
}

/** A recording of this league (never another league's). */
export async function leagueVideo(leagueId: number, id: number): Promise<VideoRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [v] = await db.select().from(videos).where(and(eq(videos.id, id), eq(videos.leagueId, leagueId))).limit(1);
  return v ?? null;
}

/** A venue of this league, or null. */
export async function leagueVenue(leagueId: number, id: number | null): Promise<{ id: number; name: string } | null> {
  if (!id) return null;
  const [v] = await db.select({ id: venues.id, name: venues.name }).from(venues).where(and(eq(venues.id, id), eq(venues.leagueId, leagueId))).limit(1);
  return v ?? null;
}

// ---- who can watch ----

export async function setVideoAccess(actor: Actor, leagueId: number, access: VideoAccess): Promise<void> {
  await withActor(actor, async tx => {
    const [l] = await tx.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)).for('update');
    if (!l) return;
    const settings = { ...(l.settings || {}), video: { ...(l.settings?.video || {}), access } };
    await tx.update(leagues).set({ settings }).where(eq(leagues.id, leagueId));
  });
  invalidateLeague(leagueId);
}

// ---- cameras ----

/** `source`: what sends the picture (src/lib/video/sources.ts); null when not said. */
export async function createCamera(actor: Actor, leagueId: number, input: { name: string; venueId: number | null; source?: CameraSource | null }): Promise<CameraRow> {
  const [c] = await withActor(actor, tx => tx.insert(cameras).values({
    leagueId, name: input.name, venueId: input.venueId, source: input.source ?? null, provider: 'none', state: 'off',
  }).returning());
  await announceVideo(leagueId, [], { menu: true });
  return c;
}

/** `source` left out (undefined) keeps what sends the picture as it is. */
export async function updateCamera(actor: Actor, cam: CameraRow, input: { name: string; venueId: number | null; source?: CameraSource | null }): Promise<void> {
  await withActor(actor, tx => tx.update(cameras).set({
    name: input.name, venueId: input.venueId, ...(input.source !== undefined ? { source: input.source } : {}),
  }).where(eq(cameras.id, cam.id)));
  const l = await db.select({ timezone: leagues.timezone }).from(leagues).where(eq(leagues.id, cam.leagueId)).limit(1);
  const today = todayIn(l[0]?.timezone || 'UTC');
  // the games it streams may have changed
  const before = await cameraGames(cam, addDays(today, -1), addDays(today, 1));
  const after = await cameraGames({ ...cam, venueId: input.venueId }, addDays(today, -1), addDays(today, 1));
  await announceVideo(cam.leagueId, [...before, ...after].map(g => g.id));
}

/** Use the demo sample on a camera (to try the watch pages before a real camera is set up). */
export async function makeDemoCamera(actor: Actor, cam: CameraRow): Promise<void> {
  if (cam.provider === 'cloudflare' && cam.inputId) {
    try {
      await cfApi.deleteLiveInput(cam.inputId);
    } catch (e) {
      if ((e as cfApi.VideoServiceError).status !== 404) throw e;
    }
  }
  await withActor(actor, tx => tx.update(cameras).set({
    provider: 'demo', inputId: `demo-${cam.id}`, ingest: null, state: 'off', stateAt: new Date(), error: null,
    oldInputs: cam.inputId && cam.provider === 'cloudflare' ? [...(cam.oldInputs || []), cam.inputId].slice(-20) : cam.oldInputs,
  }).where(eq(cameras.id, cam.id)));
  await announceVideo(cam.leagueId, [], { menu: true });
}

// ---- recordings ----

export async function assignVideo(actor: Actor, v: VideoRow, gameId: number | null): Promise<void> {
  await withActor(actor, tx => tx.update(videos).set({ gameId, matched: 'office' }).where(eq(videos.id, v.id)));
  await announceVideo(v.leagueId, [v.gameId, gameId]);
}

export async function setVideoHidden(actor: Actor, v: VideoRow, hidden: boolean): Promise<void> {
  await withActor(actor, tx => tx.update(videos).set({ hidden }).where(eq(videos.id, v.id)));
  await announceVideo(v.leagueId, [v.gameId], { menu: true });
}

/** Delete a recording here and at Cloudflare. */
export async function deleteVideo(actor: Actor, v: VideoRow): Promise<void> {
  if (v.provider === 'cloudflare') {
    try {
      await cfApi.deleteVideoAt(v.videoId);
    } catch (e) {
      if ((e as cfApi.VideoServiceError).status !== 404) throw e;
    }
  }
  await withActor(actor, tx => tx.delete(videos).where(eq(videos.id, v.id)));
  await announceVideo(v.leagueId, [v.gameId], { menu: true });
}

// ---- what the office pages show ----

export interface CameraListItem extends CameraRow {
  venueName: string | null;
  recordings: number;
  next: GameRow | null;
}

export async function cameraList(leagueId: number, tz: string): Promise<CameraListItem[]> {
  const rows = await db.select({ c: cameras, venueName: venues.name }).from(cameras)
    .leftJoin(venues, eq(venues.id, cameras.venueId))
    .where(eq(cameras.leagueId, leagueId)).orderBy(asc(cameras.name), asc(cameras.id));
  if (!rows.length) return [];
  const counts = await db.select({ cameraId: videos.cameraId, n: count() }).from(videos)
    .where(inArray(videos.cameraId, rows.map(r => r.c.id))).groupBy(videos.cameraId);
  const today = todayIn(tz);
  const out: CameraListItem[] = [];
  for (const r of rows) {
    const upcoming = await cameraGames(r.c, today, addDays(today, 60));
    out.push({
      ...r.c, venueName: r.venueName, recordings: counts.find(x => x.cameraId === r.c.id)?.n ?? 0,
      next: upcoming.find(g => g.status === 'live' || g.status === 'scheduled') ?? null,
    });
  }
  return out;
}

export interface RecordingCounts {
  total: number;
  ready: number;
  unassigned: number;
  saving: number;
  failed: number;
  hidden: number;
}

export async function recordingCounts(leagueId: number): Promise<RecordingCounts> {
  const [r] = await db.select({
    total: count(),
    ready: sql<number>`count(*) filter (where ${videos.status} = 'ready' and not ${videos.hidden} and ${videos.gameId} is not null)::int`,
    unassigned: sql<number>`count(*) filter (where ${videos.gameId} is null and ${videos.status} <> 'error')::int`,
    saving: sql<number>`count(*) filter (where ${videos.status} in ('recording', 'processing'))::int`,
    failed: sql<number>`count(*) filter (where ${videos.status} = 'error')::int`,
    hidden: sql<number>`count(*) filter (where ${videos.hidden})::int`,
  }).from(videos).where(eq(videos.leagueId, leagueId));
  return { total: r?.total ?? 0, ready: r?.ready ?? 0, unassigned: r?.unassigned ?? 0, saving: r?.saving ?? 0, failed: r?.failed ?? 0, hidden: r?.hidden ?? 0 };
}

export const RECORDING_FILTERS = ['all', 'unassigned', 'hidden', 'failed'] as const;
export type RecordingFilter = (typeof RECORDING_FILTERS)[number];

export interface RecordingRow extends VideoRow {
  cameraName: string | null;
  game: (GameRow & { home: string; away: string }) | null;
}

export async function recordings(leagueId: number, opts: { show?: RecordingFilter; cameraId?: number; page?: number; per?: number } = {}) {
  const per = opts.per ?? 30;
  const page = Math.max(1, opts.page ?? 1);
  const where: SQL[] = [eq(videos.leagueId, leagueId)];
  if (opts.show === 'unassigned') where.push(isNull(videos.gameId), ne(videos.status, 'error'));
  if (opts.show === 'hidden') where.push(eq(videos.hidden, true));
  if (opts.show === 'failed') where.push(eq(videos.status, 'error'));
  if (opts.cameraId) where.push(eq(videos.cameraId, opts.cameraId));
  const [{ n }] = await db.select({ n: count() }).from(videos).where(and(...where));
  const rows = await db.select({ v: videos, cameraName: cameras.name }).from(videos)
    .leftJoin(cameras, eq(cameras.id, videos.cameraId))
    .where(and(...where))
    .orderBy(desc(sql`coalesce(${videos.startedAt}, ${videos.createdAt})`), desc(videos.id))
    .limit(per).offset((page - 1) * per);
  const gameIds = [...new Set(rows.map(r => r.v.gameId).filter((x): x is number => !!x))];
  const gameRows = gameIds.length ? await db.select().from(games).where(inArray(games.id, gameIds)) : [];
  const teamIds = [...new Set(gameRows.flatMap(g => [g.homeTeamId, g.awayTeamId]))];
  const teamRows = teamIds.length ? await db.select({ id: teams.id, abbr: teams.abbr, name: teams.name }).from(teams).where(inArray(teams.id, teamIds)) : [];
  const tname = (id: number) => teamRows.find(t => t.id === id)?.abbr || teamRows.find(t => t.id === id)?.name || '?';
  const list: RecordingRow[] = rows.map(r => {
    const g = gameRows.find(x => x.id === r.v.gameId);
    return { ...r.v, cameraName: r.cameraName, game: g ? { ...g, home: tname(g.homeTeamId), away: tname(g.awayTeamId) } : null };
  });
  return { list, total: n, page, per, pages: Math.max(1, Math.ceil(n / per)) };
}

/** Games a recording could show: the league's games around the day it was made. */
export async function gamesNear(leagueId: number, at: Date | null, tz: string): Promise<(GameRow & { home: string; away: string })[]> {
  const day = localParts(at ?? new Date(), tz).date;
  const rows = await db.select().from(games).where(and(
    eq(games.leagueId, leagueId), gte(games.date, addDays(day, -2)), lte(games.date, addDays(day, 2)), eq(games.autoCancelled, false),
  )).orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(60);
  const teamIds = [...new Set(rows.flatMap(g => [g.homeTeamId, g.awayTeamId]))];
  const teamRows = teamIds.length ? await db.select({ id: teams.id, abbr: teams.abbr }).from(teams).where(inArray(teams.id, teamIds)) : [];
  const tname = (id: number) => teamRows.find(t => t.id === id)?.abbr || '?';
  return rows.map(g => ({ ...g, home: tname(g.homeTeamId), away: tname(g.awayTeamId) }));
}

/** A game of this league (for moving a recording to it). */
export async function leagueGame(leagueId: number, id: number): Promise<GameRow | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [g] = await db.select().from(games).where(and(eq(games.id, id), eq(games.leagueId, leagueId))).limit(1);
  return g ?? null;
}

/** The league's rinks, for the camera forms. */
export function leagueVenues(leagueId: number): Promise<{ id: number; name: string }[]> {
  return db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, leagueId)).orderBy(asc(venues.name));
}

/** The league's games between two days, as a recording's "move to game" choices. */
export async function gamesBetween(leagueId: number, fromDay: string, toDay: string): Promise<(GameRow & { home: string; away: string })[]> {
  const rows = await db.select().from(games).where(and(
    eq(games.leagueId, leagueId), gte(games.date, fromDay), lte(games.date, toDay), eq(games.autoCancelled, false),
  )).orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(400);
  const teamIds = [...new Set(rows.flatMap(g => [g.homeTeamId, g.awayTeamId]))];
  const teamRows = teamIds.length ? await db.select({ id: teams.id, abbr: teams.abbr, name: teams.name }).from(teams).where(inArray(teams.id, teamIds)) : [];
  const tname = (id: number) => { const t = teamRows.find(x => x.id === id); return t?.abbr || t?.name || '?'; };
  return rows.map(g => ({ ...g, home: tname(g.homeTeamId), away: tname(g.awayTeamId) }));
}

export interface WatchStats {
  /** hours watched */
  hours: number;
  /** people (or anonymous views) who watched */
  viewers: number;
  live: number;
  replay: number;
}

/** Watch time in the league over the last `days` days. */
export async function watchStats(leagueId: number, days = 30): Promise<WatchStats> {
  const since = new Date(Date.now() - days * 86_400_000);
  const [r] = await db.select({
    seconds: sql<number>`coalesce(sum(${videoViews.seconds}), 0)::int`,
    viewers: sql<number>`count(distinct coalesce(${videoViews.userId}::text, ${videoViews.id}))::int`,
    live: sql<number>`coalesce(sum(${videoViews.seconds}) filter (where ${videoViews.kind} = 'live'), 0)::int`,
    replay: sql<number>`coalesce(sum(${videoViews.seconds}) filter (where ${videoViews.kind} = 'replay'), 0)::int`,
  }).from(videoViews).where(and(eq(videoViews.leagueId, leagueId), gte(videoViews.startedAt, since)));
  const h = (s: number) => Math.round((Number(s) || 0) / 360) / 10;
  return { hours: h(r?.seconds ?? 0), viewers: r?.viewers ?? 0, live: h(r?.live ?? 0), replay: h(r?.replay ?? 0) };
}
