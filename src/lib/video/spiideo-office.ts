// What the office's Spiideo pages read: the games a Spiideo camera streams, its season's broadcasts
// for the spreadsheet, and how it is doing (the last broadcast received, the next one). The rules
// and the file itself are in spiideo.ts (pure).
import 'server-only';
import { and, desc, eq, max, sql } from 'drizzle-orm';
import { db } from '@/db';
import { games, videos } from '@/db/schema';
import { platformName } from '@/lib/commerce/settings';
import { todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { getCurrentSeason, leagueAbsoluteUrl, type League } from '@/lib/leagues';
import { leagueVenues } from './office';
import { broadcastGames, outputName, scheduleRange, type ScheduleGame, type ScheduleSetup } from './spiideo';
import { cameraGames, leagueCameras, resolveCamera, type CameraRow, type GameRow, type VideoRow } from './state';

/**
 * The camera's games between two days that it really streams: set to it, or at its rink without a
 * camera of their own (a second camera at the same rink streams none of them: the first one does).
 */
export async function streamedGames(cam: CameraRow, fromDay: string, toDay: string): Promise<GameRow[]> {
  const [list, cams, tm] = await Promise.all([cameraGames(cam, fromDay, toDay), leagueCameras(cam.leagueId), leagueTeams(cam.leagueId)]);
  const home = new Map([...tm.values()].map(t => [t.id, t.homeVenueId ?? null]));
  return list.filter(g => resolveCamera(g, cams, home)?.id === cam.id);
}

/** The last day of the league's current season: its end date, or its last game, whichever is later. */
export async function seasonEndDay(leagueId: number): Promise<string | null> {
  const season = await getCurrentSeason(leagueId);
  if (!season) return null;
  const [r] = await db.select({ last: max(games.date) }).from(games).where(and(eq(games.leagueId, leagueId), eq(games.seasonId, season.id)));
  const days = [season.endDate, r?.last ?? null].filter((d): d is string => !!d).sort();
  return days.at(-1) ?? null;
}

/** The range the schedule covers when none is chosen: today to the end of the season. */
export async function defaultScheduleRange(league: Pick<League, 'id' | 'timezone'>, q: { from?: string | null; to?: string | null } = {}): Promise<{ from: string; to: string }> {
  return scheduleRange(q, todayIn(league.timezone), await seasonEndDay(league.id));
}

const fullName = (t: { city: string; name: string } | undefined) => (t ? `${t.city} ${t.name}`.trim() : '');

export interface SpiideoSchedule {
  /** the broadcasts, in order (cancelled and postponed games left out) */
  games: ScheduleGame[];
  setup: ScheduleSetup;
  /** the camera's rink */
  venue: string | null;
}

/** The broadcasts to schedule in Spiideo Play for the camera's games in a range. */
export async function spiideoSchedule(league: League, cam: CameraRow, range: { from: string; to: string }): Promise<SpiideoSchedule> {
  const [list, tm, venueRows, platform, site] = await Promise.all([
    streamedGames(cam, range.from, range.to),
    leagueTeams(league.id),
    leagueVenues(league.id),
    platformName(),
    leagueAbsoluteUrl(league),
  ]);
  const venueName = (id: number | null) => (id ? venueRows.find(v => v.id === id)?.name ?? null : null);
  const venue = venueName(cam.venueId);
  const rows = broadcastGames(list.map(g => ({
    id: g.id, date: g.date, time: g.time, status: g.status, autoCancelled: g.autoCancelled, gameNumber: g.gameNumber,
    home: fullName(tm.get(g.homeTeamId)), away: fullName(tm.get(g.awayTeamId)),
    venue: g.venueName || venueName(g.venueId) || venue || '',
  })));
  return {
    games: rows,
    venue,
    setup: {
      timezone: league.timezone,
      output: outputName(platform, venue, cam.name),
      site,
      ingest: cam.provider === 'cloudflare' ? cam.ingest ?? null : null,
    },
  };
}

export interface SpiideoStatus {
  /** the latest broadcast received from the camera (its recording) */
  last: (Pick<VideoRow, 'status' | 'startedAt' | 'createdAt'> & { game: string | null }) | null;
  /** the next game it streams (or the one on now) */
  next: (GameRow & { title: string }) | null;
  /** today, in the league's time zone */
  today: string;
  /** the schedule's range when none is chosen (today to the end of the season, or six months on) */
  range: { from: string; to: string };
  /** whether that range runs to the end of the season */
  toSeasonEnd: boolean;
  /** broadcasts to schedule in that range */
  upcoming: number;
  /** of those, games without a start time yet */
  untimed: number;
}

/** How a Spiideo camera is doing, and what is left to schedule this season. */
export async function spiideoStatus(league: League, cam: CameraRow): Promise<SpiideoStatus> {
  const today = todayIn(league.timezone);
  const end = await seasonEndDay(league.id);
  const range = scheduleRange({}, today, end);
  const [list, tm, [last]] = await Promise.all([
    streamedGames(cam, range.from, range.to),
    leagueTeams(league.id),
    db.select({ status: videos.status, startedAt: videos.startedAt, createdAt: videos.createdAt, gameId: videos.gameId }).from(videos)
      .where(eq(videos.cameraId, cam.id))
      .orderBy(desc(sql`coalesce(${videos.startedAt}, ${videos.createdAt})`), desc(videos.id)).limit(1),
  ]);
  const abbr = (id: number) => tm.get(id)?.abbr || tm.get(id)?.name || '?';
  let lastGame: string | null = null;
  if (last?.gameId) {
    const [g] = await db.select({ homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId }).from(games).where(eq(games.id, last.gameId)).limit(1);
    if (g) lastGame = `${abbr(g.awayTeamId)} at ${abbr(g.homeTeamId)}`;
  }
  const next = list.find(g => g.status === 'live' || g.status === 'scheduled') ?? null;
  const upcoming = broadcastGames(list.map(g => ({ ...g, home: '', away: '', venue: '' })));
  return {
    last: last ? { status: last.status, startedAt: last.startedAt, createdAt: last.createdAt, game: lastGame } : null,
    next: next ? { ...next, title: `${abbr(next.awayTeamId)} at ${abbr(next.homeTeamId)}` } : null,
    today,
    range,
    toSeasonEnd: !!end && range.to === end,
    upcoming: upcoming.length,
    untimed: upcoming.filter(g => !g.time).length,
  };
}
