// Cameras, recordings and what a game's video is right now.
//
//  - A camera streams the games at its rink (cameras.venue_id), or a game set to it
//    (games.camera_id). A game without a rink uses its home team's rink.
//  - Demo cameras ("demo") play a sample video while one of their games is live; real ones
//    (Cloudflare Stream) are on air while their encoder is sending video.
//  - Each broadcast is recorded; the recording becomes the replay of the camera's game whose
//    puck drop is nearest (a reconnect makes a second part). The office can move one by hand.
// (no 'server-only' guard: the job runner, scripts/worker.ts, loads this outside Next)
import { and, asc, eq, gte, inArray, isNull, lte, notInArray, or, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { cameras, games, teams, videos } from '@/db/schema';
import { invalidate, scopes } from '@/lib/cache';
import { addDays, localParts, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { publishGame } from '@/lib/live/publish';
import { streamConfigured, type VideoRecord } from './cloudflare';
import { HOUR, pickGame, puckDrop, toCandidate } from './match';
import { getVideoSecret } from './secrets';

export type CameraRow = typeof cameras.$inferSelect;
export type VideoRow = typeof videos.$inferSelect;
export type GameRow = typeof games.$inferSelect;

/** What demo cameras play. */
export const SAMPLE = { src: '/demo/sample.mp4', poster: '/demo/sample.jpg' } as const;

/** Cache scope of a league's video lists (watch pages). */
export const videoScope = (leagueId: number) => `video:${leagueId}`;

export interface LeagueTz {
  id: number;
  timezone: string;
}

/** A league's cameras, oldest first (the first camera at a rink streams its games). */
export function leagueCameras(leagueId: number): Promise<CameraRow[]> {
  return db.select().from(cameras).where(eq(cameras.leagueId, leagueId)).orderBy(asc(cameras.id));
}

export async function cameraById(id: number | null | undefined): Promise<CameraRow | null> {
  if (!id) return null;
  const [c] = await db.select().from(cameras).where(eq(cameras.id, id)).limit(1);
  return c ?? null;
}

/** Each team's home rink, for games without a rink of their own. */
async function homeVenues(leagueId: number): Promise<Map<number, number | null>> {
  const tm = await leagueTeams(leagueId);
  return new Map([...tm.values()].map(t => [t.id, t.homeVenueId ?? null]));
}

/** The camera that streams a game. */
export function resolveCamera(
  g: Pick<GameRow, 'cameraId' | 'venueId' | 'homeTeamId'>,
  cams: CameraRow[],
  homeVenue: Map<number, number | null>,
): CameraRow | null {
  if (g.cameraId) return cams.find(c => c.id === g.cameraId) ?? null;
  const venue = g.venueId ?? homeVenue.get(g.homeTeamId) ?? null;
  if (!venue) return null;
  return cams.find(c => c.venueId === venue) ?? null;
}

/** The camera that streams one game (or null). */
export async function cameraForGame(g: Pick<GameRow, 'leagueId' | 'cameraId' | 'venueId' | 'homeTeamId'>): Promise<CameraRow | null> {
  const [cams, home] = await Promise.all([leagueCameras(g.leagueId), homeVenues(g.leagueId)]);
  return resolveCamera(g, cams, home);
}

/** Cloudflare videos can be played once the platform holds a key to sign their links. */
export async function streamPlayable(): Promise<boolean> {
  if (!streamConfigured()) return false;
  return !!(await getVideoSecret('stream.key'));
}

/** A camera fans can watch: a demo one, or one connected to Cloudflare when its videos can be played. */
export function cameraUsable(c: CameraRow | null | undefined, canPlayService: boolean): c is CameraRow {
  return !!c && (c.provider === 'demo' || (c.provider === 'cloudflare' && !!c.inputId && canPlayService));
}

export const videoPlayable = (v: Pick<VideoRow, 'provider'>, canPlayService: boolean) =>
  v.provider === 'demo' || (v.provider === 'cloudflare' && canPlayService);

/**
 * What a game's video is now, the same for everyone:
 *   live      the camera is sending video during the game
 *   pregame   the camera is on before today's game (the warm-up)
 *   waiting   the game is under way but the camera isn't sending video
 *   upcoming  the game will be streamed
 *   replay    the game's recording is ready
 *   saving    the game is over and its recording is still being saved
 */
export type VideoStateKind = 'live' | 'pregame' | 'waiting' | 'upcoming' | 'replay' | 'saving';

export interface GameVideoState {
  state: VideoStateKind;
  /** the camera that streams the game (or that recorded its replay) */
  camera: CameraRow | null;
  /** replay parts, in order */
  ready: VideoRow[];
  /** the camera is sending video now */
  onAir: boolean;
}

export const LIVE_STATES: VideoStateKind[] = ['live', 'pregame', 'waiting'];

/** The video state of each game (games without video are left out). */
export async function videoStates(league: LeagueTz, list: GameRow[], now = Date.now()): Promise<Map<number, GameVideoState>> {
  const out = new Map<number, GameVideoState>();
  if (!list.length) return out;
  const [cams, home, canPlay] = await Promise.all([leagueCameras(league.id), homeVenues(league.id), streamPlayable()]);
  const ids = list.map(g => g.id);
  const vids = await db.select().from(videos)
    .where(and(inArray(videos.gameId, ids), eq(videos.hidden, false)))
    .orderBy(asc(videos.startedAt), asc(videos.id));

  // demo cameras are on air while one of their games is live
  const demoOn = new Set<number>();
  if (cams.some(c => c.provider === 'demo')) {
    const live = await db.select({ cameraId: games.cameraId, venueId: games.venueId, homeTeamId: games.homeTeamId })
      .from(games).where(and(eq(games.leagueId, league.id), eq(games.status, 'live')));
    for (const g of live) {
      const c = resolveCamera(g, cams, home);
      if (c?.provider === 'demo') demoOn.add(c.id);
    }
  }

  const today = todayIn(league.timezone, now);
  for (const g of list) {
    if (g.status === 'cancelled' || g.status === 'postponed' || g.autoCancelled) continue;
    const cam = resolveCamera(g, cams, home);
    const camOk = cameraUsable(cam, canPlay);
    const mine = vids.filter(v => v.gameId === g.id && videoPlayable(v, canPlay));
    const ready = mine.filter(v => v.status === 'ready');
    const onAir = camOk && (cam.provider === 'demo' ? demoOn.has(cam.id) : cam.state === 'on');
    let state: VideoStateKind | null = null;
    if (g.status === 'final') {
      if (ready.length) state = 'replay';
      else if (mine.some(v => v.status === 'recording' || v.status === 'processing')) state = 'saving';
    } else if (g.status === 'live') {
      if (camOk) state = onAir ? 'live' : 'waiting';
    } else if (camOk) {
      state = onAir && g.date === today && puckDrop(g, league.timezone) - now < 2 * HOUR ? 'pregame' : 'upcoming';
    }
    if (!state) continue;
    // a replay shows the camera that recorded it
    const recordedBy = state === 'replay' ? cams.find(c => c.id === ready[0].cameraId) ?? null : null;
    out.set(g.id, { state, camera: recordedBy ?? (camOk ? cam : null), ready, onAir });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Recordings and the game each one shows
// ---------------------------------------------------------------------------------------------

/** A camera's games between two days: set to it, or at its rink without a camera of their own. */
export function cameraGames(cam: Pick<CameraRow, 'id' | 'leagueId' | 'venueId'>, fromDay: string, toDay: string): Promise<GameRow[]> {
  const mine: SQL[] = [eq(games.cameraId, cam.id)];
  if (cam.venueId) {
    mine.push(and(isNull(games.cameraId), eq(games.venueId, cam.venueId))!);
    mine.push(and(
      isNull(games.cameraId), isNull(games.venueId),
      inArray(games.homeTeamId, db.select({ id: teams.id }).from(teams).where(eq(teams.homeVenueId, cam.venueId))),
    )!);
  }
  return db.select().from(games).where(and(
    eq(games.leagueId, cam.leagueId), gte(games.date, fromDay), lte(games.date, toDay),
    eq(games.autoCancelled, false), notInArray(games.status, ['cancelled', 'postponed']), or(...mine),
  )).orderBy(asc(games.date), asc(games.time), asc(games.id));
}

/** The camera's game a broadcast that began at `at` shows, if one is close. */
export async function matchGameFor(cam: CameraRow | null, at: Date | null, tz: string, inProgress = false): Promise<number | null> {
  if (!cam || !at) return null;
  const day = localParts(at, tz).date;
  const list = await cameraGames(cam, addDays(day, -1), addDays(day, 1));
  return pickGame(list.map(g => toCandidate(g, tz)), at.getTime(), inProgress);
}

export interface SaveResult {
  id: number;
  gameId: number | null;
  changed: boolean;
  created: boolean;
}

/** Keep a recording up to date (new, or its status, length or game changed). */
export async function saveVideo(league: LeagueTz, r: VideoRecord, cam: CameraRow | null): Promise<SaveResult> {
  const [cur] = await db.select().from(videos).where(and(eq(videos.provider, r.provider), eq(videos.videoId, r.videoId))).limit(1);
  const now = new Date();
  if (!cur) {
    const startedAt = r.startedAt ?? now;
    const gameId = await matchGameFor(cam, startedAt, league.timezone, r.status === 'recording');
    const [row] = await db.insert(videos).values({
      leagueId: league.id, provider: r.provider, videoId: r.videoId, cameraId: cam?.id ?? r.cameraId ?? null,
      gameId, matched: gameId ? 'auto' : null, status: r.status, durationSec: r.durationSec, startedAt,
      readyAt: r.status === 'ready' ? now : null, error: r.error,
    }).onConflictDoNothing().returning({ id: videos.id });
    if (row) return { id: row.id, gameId, changed: true, created: true };
    // another instance saved it at the same moment
    const [again] = await db.select({ id: videos.id, gameId: videos.gameId }).from(videos)
      .where(and(eq(videos.provider, r.provider), eq(videos.videoId, r.videoId))).limit(1);
    return { id: again?.id ?? 0, gameId: again?.gameId ?? null, changed: false, created: false };
  }
  const upd: Partial<typeof videos.$inferInsert> = {};
  if (r.status !== cur.status) {
    upd.status = r.status;
    if (r.status === 'ready') upd.readyAt = now;
  }
  if (r.durationSec && r.durationSec !== cur.durationSec) upd.durationSec = r.durationSec;
  if ((r.error || null) !== (cur.error || null)) upd.error = r.error || null;
  if (!cur.cameraId && cam) upd.cameraId = cam.id;
  let gameId = cur.gameId;
  if (!cur.gameId && !cur.matched) {
    const gid = await matchGameFor(cam ?? (await cameraById(cur.cameraId)), cur.startedAt ?? r.startedAt, league.timezone);
    if (gid) {
      upd.gameId = gid;
      upd.matched = 'auto';
      gameId = gid;
    }
  }
  if (Object.keys(upd).length) await db.update(videos).set(upd).where(eq(videos.id, cur.id));
  return { id: cur.id, gameId, changed: Object.keys(upd).length > 0, created: false };
}

/**
 * After recordings changed: open game pages load their video again, and the league's watch
 * pages (and its Watch tab, when the first video arrives) are worked out again.
 */
export async function announceVideo(leagueId: number, gameIds: (number | null | undefined)[], opts: { menu?: boolean } = {}): Promise<void> {
  invalidate(videoScope(leagueId), ...(opts.menu ? [scopes.league(leagueId)] : []));
  for (const id of new Set(gameIds.filter((x): x is number => !!x))) {
    await publishGame(id, 'video').catch(() => {});
  }
}

/** Game pages that show a camera's games around today load their video again. */
export async function announceCamera(cam: CameraRow, tz: string): Promise<void> {
  const today = todayIn(tz);
  const list = await cameraGames(cam, addDays(today, -1), addDays(today, 1));
  await announceVideo(cam.leagueId, list.map(g => g.id));
}
