// Everything My Hockey shows, for one person: their teams' live, upcoming and recent games, where
// each team stands, news from their teams and leagues, and what they can watch.
import 'server-only';
import { and, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { db } from '@/db';
import { games, leagues as leaguesTable, news, teams, videos } from '@/db/schema';
import { toSummary, type GameSummary } from '@/components/hockey/summary';
import type { Viewer } from '@/lib/auth/permissions';
import { entitlementsFor, packagesCovering, videoAccess, type Access, type Entitlement, type PackageOffer } from '@/lib/commerce/access';
import { addDays, localParts, todayIn } from '@/lib/dates';
import { gamesAround, liveGames, scheduleFor, standingsFor, type ScheduleGame } from '@/lib/hockey/queries';
import type { StandingsRow } from '@/lib/hockey/standings';
import { getCurrentSeason, leaguesByIds, listLeagues, type League } from '@/lib/leagues';
import { followedLeagueIds, followedTeams, type FollowedTeam } from './follows';

export interface TeamStanding {
  /** place in its division (or the league, without divisions) */
  position: number;
  of: number;
  group: string | null;
  row: StandingsRow;
}

export interface TeamCard {
  team: FollowedTeam;
  href: string;
  standing: TeamStanding | null;
  next: GameSummary | null;
  last: GameSummary | null;
}

export interface NewsItem {
  id: number;
  title: string;
  summary: string | null;
  imageKey: string | null;
  kind: string;
  gameId: number | null;
  gameVersion: number | null;
  publishedAt: Date | null;
  href: string;
  league: string;
  team: string | null;
}

export interface WatchInfo {
  league: League;
  access: Access;
  offer: PackageOffer | null;
}

export interface LeagueStrip {
  league: League;
  games: GameSummary[];
}

export interface MyHockey {
  teams: FollowedTeam[];
  leagues: League[];
  followedLeagues: League[];
  live: GameSummary[];
  upcoming: GameSummary[];
  recent: GameSummary[];
  cards: TeamCard[];
  strips: LeagueStrip[];
  news: NewsItem[];
  watch: WatchInfo[];
  passes: Entitlement[];
  topics: string[];
  /** the person's own time zone, or their first team's */
  tz: string;
}

const gameHref = (slug: string, id: number) => `/${slug}/games/${id}`;
const startOf = (g: ScheduleGame) => g.startsAt?.getTime() ?? Date.parse(`${g.date}T${g.time || '12:00'}:00Z`);

export async function loadMyHockey(viewer: Viewer, userTz: string | null): Promise<MyHockey> {
  const [teamList, leagueFollowIds] = await Promise.all([followedTeams(viewer.id), followedLeagueIds(viewer.id)]);
  const ids = [...new Set([...teamList.map(t => t.leagueId), ...leagueFollowIds])];
  const leagues = (await leaguesByIds(ids)).filter(l => l.status === 'active');
  const byId = new Map(leagues.map(l => [l.id, l]));
  const myTeams = teamList.filter(t => byId.has(t.leagueId));
  const teamIds = new Set(myTeams.map(t => t.id));
  const multi = leagues.length > 1;
  const label = (leagueId: number) => (multi ? byId.get(leagueId)?.abbreviation || byId.get(leagueId)?.shortName || null : null);
  const summary = (g: ScheduleGame, extra: Partial<GameSummary> = {}) => {
    const l = byId.get(g.leagueId)!;
    return toSummary(g, gameHref(l.slug, g.id), l.rules.periods.count, { leagueLabel: label(g.leagueId), hasVideo: !!g.cameraId, ...extra });
  };
  const tz = userTz || (myTeams[0] ? byId.get(myTeams[0].leagueId)?.timezone : leagues[0]?.timezone) || 'America/Toronto';

  const seasons = new Map<number, number>();
  await Promise.all(leagues.map(async l => {
    const s = await getCurrentSeason(l.id);
    if (s) seasons.set(l.id, s.id);
  }));

  // each team's next games and latest results, and where it stands
  const perTeam = await Promise.all(myTeams.map(async t => {
    const l = byId.get(t.leagueId)!;
    const seasonId = seasons.get(l.id);
    if (!seasonId) return { t, upcoming: [] as ScheduleGame[], recent: [] as ScheduleGame[] };
    const today = todayIn(l.timezone);
    const [upcoming, recent] = await Promise.all([
      scheduleFor(l, seasonId, { teamId: t.id, from: today, to: addDays(today, 21), order: 'asc', limit: 6 }),
      scheduleFor(l, seasonId, { teamId: t.id, status: 'final', order: 'desc', limit: 3 }),
    ]);
    // a game still marked scheduled hours after its start is waiting for its score, not coming up
    const stale = Date.now() - 3 * 3_600_000;
    return {
      t,
      upcoming: upcoming.filter(g => g.status === 'live' || ((g.status === 'scheduled' || g.status === 'postponed') && startOf(g) > stale)),
      recent,
    };
  }));
  const standings = new Map<number, Awaited<ReturnType<typeof standingsFor>>>();
  await Promise.all([...new Set(myTeams.map(t => t.leagueId))].map(async lid => {
    const seasonId = seasons.get(lid);
    if (seasonId) standings.set(lid, await standingsFor(byId.get(lid)!, seasonId));
  }));

  // live now: the teams' games, and every game in a followed league
  const liveRows = (await liveGames()).filter(g => byId.has(g.leagueId) && (teamIds.has(g.homeTeamId) || teamIds.has(g.awayTeamId) || leagueFollowIds.includes(g.leagueId)));
  const liveIds = new Set(liveRows.map(g => g.id));

  const dedupe = (list: ScheduleGame[]) => [...new Map(list.map(g => [g.id, g])).values()];
  const upcomingRows = dedupe(perTeam.flatMap(p => p.upcoming)).filter(g => !liveIds.has(g.id) && g.status !== 'live')
    .sort((a, b) => startOf(a) - startOf(b) || a.id - b.id).slice(0, 8);
  const recentRows = dedupe(perTeam.flatMap(p => p.recent)).sort((a, b) => startOf(b) - startOf(a) || b.id - a.id).slice(0, 6);

  // which results have a replay to watch
  const replayIds = recentRows.length
    ? new Set((await db.selectDistinct({ gameId: videos.gameId }).from(videos)
      .where(and(inArray(videos.gameId, recentRows.map(g => g.id)), eq(videos.status, 'ready'), eq(videos.hidden, false)))).map(v => v.gameId))
    : new Set<number | null>();

  const cards: TeamCard[] = perTeam.map(({ t, upcoming, recent }) => {
    const l = byId.get(t.leagueId)!;
    const st = standings.get(t.leagueId);
    let standing: TeamStanding | null = null;
    if (st) {
      const divided = st.byDivision.length > 1;
      const group = divided ? st.byDivision.find(g => g.rows.some(r => r.team.id === t.id)) : null;
      const rows = group ? group.rows : st.rows;
      const i = rows.findIndex(r => r.team.id === t.id);
      if (i >= 0) standing = { position: i + 1, of: rows.length, group: group?.name ?? null, row: rows[i] };
    }
    const next = upcoming.find(g => g.status !== 'postponed') ?? null;
    return {
      team: t,
      href: `/${l.slug}/teams/${t.slug}`,
      standing,
      next: next ? summary(next) : null,
      last: recent[0] ? summary(recent[0], { hasVideo: replayIds.has(recent[0].id) }) : null,
    };
  });

  // followed leagues: yesterday's results and today's games across the league
  const followedLeagues = leagues.filter(l => leagueFollowIds.includes(l.id));
  const strips: LeagueStrip[] = (await Promise.all(followedLeagues.map(async l => {
    const games = await gamesAround(l, seasons.get(l.id) ?? null, { back: 1, ahead: 0 });
    return { league: l, games: games.map(g => toSummary(g, gameHref(l.slug, g.id), l.rules.periods.count, { hasVideo: !!g.cameraId })) };
  }))).filter(s => s.games.length > 0);

  // news: the teams' own stories and league-wide ones from their leagues
  const newsRows = leagues.length ? await db.select({
    id: news.id, slug: news.slug, title: news.title, summary: news.summary, imageKey: news.imageKey, publishedAt: news.publishedAt,
    kind: news.kind, gameId: news.gameId, gameVersion: games.version,
    leagueSlug: leaguesTable.slug, leagueName: leaguesTable.name, teamCity: teams.city, teamName: teams.name,
  }).from(news)
    .innerJoin(leaguesTable, eq(leaguesTable.id, news.leagueId))
    .leftJoin(teams, eq(teams.id, news.teamId))
    .leftJoin(games, eq(games.id, news.gameId))
    .where(and(
      inArray(news.leagueId, leagues.map(l => l.id)), eq(news.status, 'published'), lte(news.publishedAt, new Date()),
      teamIds.size ? or(isNull(news.teamId), inArray(news.teamId, [...teamIds]), inArray(news.leagueId, leagueFollowIds.length ? leagueFollowIds : [-1])) : undefined,
    ))
    .orderBy(desc(news.publishedAt), desc(news.id)).limit(6) : [];

  // what they can watch
  const [passes, watch] = await Promise.all([
    entitlementsFor(viewer.id),
    Promise.all(leagues.map(async l => {
      const access = await videoAccess(viewer, l, { kind: 'live' });
      const offer = !access.ok && access.reason === 'purchase' ? (await packagesCovering(l.id))[0] ?? null : null;
      return { league: l, access, offer };
    })),
  ]);

  const topics = [...myTeams.map(t => `team:${t.id}`), ...followedLeagues.map(l => `league:${l.id}`)].slice(0, 24);
  return {
    teams: myTeams,
    leagues,
    followedLeagues,
    live: liveRows.slice(0, 12).map(g => summary(g)),
    upcoming: upcomingRows.map(g => summary(g)),
    recent: recentRows.map(g => summary(g, { hasVideo: replayIds.has(g.id) })),
    cards,
    strips,
    news: newsRows.map(n => ({
      id: n.id, title: n.title, summary: n.summary, imageKey: n.imageKey, kind: n.kind, gameId: n.gameId, gameVersion: n.gameVersion, publishedAt: n.publishedAt,
      href: `/${n.leagueSlug}/news/${n.slug}`, league: n.leagueName, team: n.teamName ? `${n.teamCity} ${n.teamName}` : null,
    })),
    watch,
    passes,
    topics,
    tz,
  };
}

/** For someone who follows nothing yet: games live anywhere, and the leagues to pick teams from. */
export async function loadDiscovery(): Promise<{ leagues: League[]; live: GameSummary[] }> {
  const leagues = await listLeagues();
  const byId = new Map(leagues.map(l => [l.id, l]));
  const live = (await liveGames()).filter(g => byId.has(g.leagueId)).slice(0, 6).map(g => {
    const l = byId.get(g.leagueId)!;
    return toSummary(g, gameHref(l.slug, g.id), l.rules.periods.count, { leagueLabel: l.abbreviation || l.shortName, hasVideo: !!g.cameraId });
  });
  return { leagues, live };
}

/** "Good evening", in the person's time zone. */
export function greeting(tz: string, now = Date.now()): string {
  const h = Number(localParts(now, tz).time.slice(0, 2));
  return h < 5 ? 'Hello' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
