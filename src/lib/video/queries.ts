// What the watch pages show: games on now, broadcasts coming up, and replays.
import 'server-only';
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNotNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { games, leagues, videos } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import { leagueTeams, type ScheduleGame, type TeamLite, type TeamRow } from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';
import { LIVE_STATES, streamPlayable, videoScope, videoStates, type GameRow, type GameVideoState } from './state';

const lite = (t: TeamRow): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});
const unknownTeam = (id: number): TeamLite => ({ id, slug: String(id), city: '', name: 'Team', abbr: 'TBD', primaryColor: '#64748b', secondaryColor: '#cbd5e1', logoKey: null });

/** Games with their teams, as score cards want them. */
export async function withTeams(leagueId: number, rows: GameRow[]): Promise<ScheduleGame[]> {
  const tm = await leagueTeams(leagueId);
  const t = (id: number) => {
    const row = tm.get(id);
    return row ? lite(row) : unknownTeam(id);
  };
  return rows.map(g => ({ ...g, home: t(g.homeTeamId), away: t(g.awayTeamId), ifNecessary: false }));
}

export interface Broadcast {
  game: ScheduleGame;
  video: GameVideoState;
}

/** A league's games on now (live, warm-up, or waiting for the camera) and coming up on video. */
export async function leagueBroadcasts(league: Pick<League, 'id' | 'timezone'>, opts: { teamId?: number | null; days?: number } = {}) {
  const today = todayIn(league.timezone);
  const where: SQL[] = [
    eq(games.leagueId, league.id), inArray(games.status, ['live', 'scheduled']), eq(games.autoCancelled, false),
    gte(games.date, addDays(today, -1)), lte(games.date, addDays(today, opts.days ?? 14)),
  ];
  if (opts.teamId) where.push(or(eq(games.homeTeamId, opts.teamId), eq(games.awayTeamId, opts.teamId))!);
  const rows = await db.select().from(games).where(and(...where)).orderBy(asc(games.date), asc(games.time), asc(games.id)).limit(200);
  // a scheduled game from yesterday that never started isn't coming up
  const list = rows.filter(g => g.status === 'live' || g.date >= today);
  const states = await videoStates(league, list);
  const decorated = await withTeams(league.id, list);
  const all = decorated.flatMap(g => {
    const video = states.get(g.id);
    return video ? [{ game: g, video }] : [];
  });
  return {
    live: all.filter(b => LIVE_STATES.includes(b.video.state)),
    upcoming: all.filter(b => b.video.state === 'upcoming'),
  };
}

export interface ReplayItem {
  game: ScheduleGame;
  parts: number;
  durationSec: number | null;
  /** the first part, for its still */
  first: { id: number; provider: string; videoId: string; durationSec: number | null };
}

export interface ReplayFilter {
  teamId?: number | null;
  /** YYYY-MM */
  month?: string | null;
  page?: number;
  per?: number;
}

/** A league's replays, newest game first, one card per game (a reconnect makes a second part). */
export async function leagueReplays(league: Pick<League, 'id'>, f: ReplayFilter = {}) {
  const per = f.per ?? 24;
  const page = Math.max(1, f.page ?? 1);
  const playable = await streamPlayable();
  const key = `watch:replays:${league.id}:${f.teamId ?? ''}:${f.month ?? ''}:${page}:${per}:${playable ? 1 : 0}`;
  return cached(key, [videoScope(league.id), scopes.league(league.id)], async () => {
    const where: SQL[] = [
      eq(videos.leagueId, league.id), eq(videos.status, 'ready'), eq(videos.hidden, false), isNotNull(videos.gameId),
      eq(games.status, 'final'),
    ];
    if (!playable) where.push(eq(videos.provider, 'demo'));
    if (f.teamId) where.push(or(eq(games.homeTeamId, f.teamId), eq(games.awayTeamId, f.teamId))!);
    if (f.month && /^\d{4}-\d{2}$/.test(f.month)) {
      const from = `${f.month}-01`;
      where.push(gte(games.date, from), lte(games.date, addDays(addDays(from, 32).slice(0, 8) + '01', -1)));
    }
    const [{ n }] = await db.select({ n: countDistinct(games.id) }).from(videos).innerJoin(games, eq(games.id, videos.gameId)).where(and(...where));
    const rows = await db.select({
      gameId: games.id,
      parts: count(videos.id),
      durationSec: sql<number | null>`sum(${videos.durationSec})::int`,
      firstVideo: sql<number>`min(${videos.id})::int`,
    }).from(videos).innerJoin(games, eq(games.id, videos.gameId)).where(and(...where))
      .groupBy(games.id, games.date, games.time)
      .orderBy(desc(games.date), desc(games.time), desc(games.id))
      .limit(per).offset((page - 1) * per);
    const gameRows = rows.length ? await db.select().from(games).where(inArray(games.id, rows.map(r => r.gameId))) : [];
    const firsts = rows.length ? await db.select({ id: videos.id, provider: videos.provider, videoId: videos.videoId, durationSec: videos.durationSec })
      .from(videos).where(inArray(videos.id, rows.map(r => r.firstVideo))) : [];
    const decorated = new Map((await withTeams(league.id, gameRows)).map(g => [g.id, g]));
    const items: ReplayItem[] = rows.flatMap(r => {
      const game = decorated.get(r.gameId);
      const first = firsts.find(v => v.id === r.firstVideo);
      return game && first ? [{ game, parts: r.parts, durationSec: r.durationSec, first }] : [];
    });
    return { items, total: n, page, per, pages: Math.max(1, Math.ceil(n / per)) };
  }, 60_000);
}

/** Months with replays (for the filter), newest first. */
export async function replayMonths(leagueId: number): Promise<string[]> {
  return cached(`watch:months:${leagueId}`, [videoScope(leagueId), scopes.league(leagueId)], async () => {
    const rows = await db.selectDistinct({ m: sql<string>`to_char(${games.date}, 'YYYY-MM')` }).from(videos)
      .innerJoin(games, eq(games.id, videos.gameId))
      .where(and(eq(videos.leagueId, leagueId), eq(videos.status, 'ready'), eq(videos.hidden, false)));
    return rows.map(r => r.m).sort().reverse();
  }, 120_000);
}

/** The latest replays across leagues (for the platform's watch page). */
export async function latestReplays(leagueIds: number[], limit = 12): Promise<{ leagueId: number; gameId: number; parts: number; durationSec: number | null; firstVideo: number }[]> {
  if (!leagueIds.length) return [];
  const playable = await streamPlayable();
  return cached(`watch:latest:${leagueIds.join(',')}:${limit}:${playable ? 1 : 0}`, [scopes.platform(), ...leagueIds.map(videoScope)], async () => {
    const where: SQL[] = [
      inArray(videos.leagueId, leagueIds), eq(videos.status, 'ready'), eq(videos.hidden, false), isNotNull(videos.gameId), eq(games.status, 'final'),
    ];
    if (!playable) where.push(eq(videos.provider, 'demo'));
    return db.select({
      leagueId: games.leagueId,
      gameId: games.id,
      parts: count(videos.id),
      durationSec: sql<number | null>`sum(${videos.durationSec})::int`,
      firstVideo: sql<number>`min(${videos.id})::int`,
    }).from(videos).innerJoin(games, eq(games.id, videos.gameId)).innerJoin(leagues, eq(leagues.id, games.leagueId))
      .where(and(...where))
      .groupBy(games.id, games.leagueId, games.date, games.time)
      .orderBy(desc(games.date), desc(games.time), desc(games.id))
      .limit(limit);
  }, 60_000);
}

/** One game's replay parts and live state, for its theatre page. */
export async function gameBroadcast(league: Pick<League, 'id' | 'timezone'>, gameId: number): Promise<Broadcast | null> {
  const [g] = await db.select().from(games).where(and(eq(games.id, gameId), eq(games.leagueId, league.id))).limit(1);
  if (!g) return null;
  const states = await videoStates(league, [g]);
  const video = states.get(g.id);
  if (!video) return null;
  const [game] = await withTeams(league.id, [g]);
  return { game, video };
}

/** Teams of a league that have played or will play on video (for the filter). */
export async function teamsForFilter(leagueId: number): Promise<TeamLite[]> {
  const tm = await leagueTeams(leagueId);
  return [...tm.values()].filter(t => t.active).sort((a, b) => `${a.city} ${a.name}`.localeCompare(`${b.city} ${b.name}`)).map(lite);
}


/** The latest replays across leagues, as cards want them (newest game first). */
export async function latestReplayItems(list: League[], limit = 12): Promise<{ league: League; item: ReplayItem }[]> {
  const rows = await latestReplays(list.map(l => l.id), limit);
  if (!rows.length) return [];
  const [gameRows, firsts] = await Promise.all([
    db.select().from(games).where(inArray(games.id, rows.map(r => r.gameId))),
    db.select({ id: videos.id, provider: videos.provider, videoId: videos.videoId, durationSec: videos.durationSec })
      .from(videos).where(inArray(videos.id, rows.map(r => r.firstVideo))),
  ]);
  const decorated = new Map<number, ScheduleGame>();
  for (const l of list) {
    const mine = gameRows.filter(g => g.leagueId === l.id);
    if (mine.length) for (const g of await withTeams(l.id, mine)) decorated.set(g.id, g);
  }
  return rows.flatMap(r => {
    const league = list.find(l => l.id === r.leagueId);
    const game = decorated.get(r.gameId);
    const first = firsts.find(v => v.id === r.firstVideo);
    return league && game && first ? [{ league, item: { game, parts: r.parts, durationSec: r.durationSec, first } }] : [];
  });
}
