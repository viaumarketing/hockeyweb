// The addresses search engines should know for a league's site: its pages, this season's teams,
// players and games, and its published news.
import 'server-only';
import { and, desc, eq, lte, notInArray, sql } from 'drizzle-orm';
import type { MetadataRoute } from 'next';
import { db } from '@/db';
import { news, rosterEntries } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { scheduleFor, seasonTeamList } from '@/lib/hockey/queries';
import { getCurrentSeason, listSeasons, type League } from '@/lib/leagues';
import { newsList } from './news';

const PAGES: [string, number][] = [
  ['/', 1], ['/scores', 0.9], ['/schedule', 0.8], ['/standings', 0.8], ['/stats', 0.7], ['/teams', 0.7],
  ['/playoffs', 0.6], ['/news', 0.7], ['/records', 0.5], ['/awards', 0.5], ['/players-of-the-week', 0.5], ['/transactions', 0.5], ['/about', 0.4],
  ['/suspensions', 0.4], ['/lists', 0.4], ['/seasons', 0.5],
];
/** A past season's pages, by ?season= */
const SEASON_PAGES = ['/standings', '/schedule', '/stats', '/playoffs', '/awards'];

/** `prefix` is '' on the league's own host and '/<slug>' on the platform's. */
export function leagueSitemap(league: League, origin: string, prefix: string): Promise<MetadataRoute.Sitemap> {
  return cached(`site:sitemap:${league.id}:${origin}${prefix}`, [scopes.league(league.id)], async () => {
    const at = (p: string) => `${origin}${prefix}${p === '/' && prefix ? '' : p}`;
    const season = await getCurrentSeason(league.id);
    const [teams, games, roster, stories, seasons] = await Promise.all([
      season ? seasonTeamList(league.id, season.id) : Promise.resolve([]),
      season ? scheduleFor(league, season.id) : Promise.resolve([]),
      season
        ? db.selectDistinct({ playerId: rosterEntries.playerId }).from(rosterEntries)
          .where(and(eq(rosterEntries.leagueId, league.id), eq(rosterEntries.seasonId, season.id), notInArray(rosterEntries.status, ['released', 'traded'])))
        : Promise.resolve([]),
      db.select({ slug: news.slug, publishedAt: news.publishedAt }).from(news)
        .where(and(eq(news.leagueId, league.id), eq(news.status, 'published'), lte(news.publishedAt, sql`now()`)))
        .orderBy(desc(news.publishedAt)).limit(2000),
      listSeasons(league.id),
    ]);
    return [
      ...PAGES.map(([p, priority]) => ({ url: at(p), changeFrequency: 'daily' as const, priority })),
      ...teams.filter(t => t.active).map(t => ({ url: at(`/teams/${t.slug}`), changeFrequency: 'daily' as const, priority: 0.6 })),
      ...roster.map(r => ({ url: at(`/players/${r.playerId}`), changeFrequency: 'weekly' as const, priority: 0.4 })),
      ...games.filter(g => g.status !== 'cancelled').map(g => ({ url: at(`/games/${g.id}`), changeFrequency: g.status === 'final' ? 'monthly' as const : 'daily' as const, priority: 0.5 })),
      ...stories.map(n => ({ url: at(`/news/${n.slug}`), lastModified: n.publishedAt ?? undefined, priority: 0.5 })),
      ...seasons.filter(s => !s.isCurrent).flatMap(s => SEASON_PAGES.map(p => ({ url: at(`${p}?season=${s.id}`), changeFrequency: 'yearly' as const, priority: 0.3 }))),
    ];
  }, 60 * 60_000);
}

const TEAM_PAGES: [string, number][] = [
  ['/', 1], ['/schedule', 0.8], ['/roster', 0.8], ['/stats', 0.7], ['/standings', 0.7], ['/news', 0.7], ['/about', 0.5],
];

/** A team's own website (its domain or subdomain): its pages and its news. */
export function teamSitemap(league: League, teamId: number, origin: string): Promise<MetadataRoute.Sitemap> {
  return cached(`site:sitemap:team:${teamId}:${origin}`, [scopes.league(league.id)], async () => {
    const stories = await newsList(league.id, { teamId, limit: 100 });
    return [
      ...TEAM_PAGES.map(([p, priority]) => ({ url: `${origin}${p === '/' ? '' : p}`, changeFrequency: 'daily' as const, priority })),
      ...stories.map(n => ({ url: `${origin}/news/${n.slug}`, lastModified: n.publishedAt ?? undefined, priority: 0.5 })),
    ];
  }, 60 * 60_000);
}
