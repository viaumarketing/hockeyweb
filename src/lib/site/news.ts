// News for the public site: a league's stories and game recaps, a team's own stories and the
// recaps of its games, one story (or its preview for the people who can edit it).
import 'server-only';
import { and, desc, eq, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '@/db';
import { games, news } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, type TeamLite } from '@/lib/hockey/queries';

export type NewsRow = typeof news.$inferSelect;

export interface NewsItem {
  id: number;
  slug: string;
  title: string;
  summary: string | null;
  imageKey: string | null;
  author: string | null;
  kind: string;
  featured: boolean;
  publishedAt: Date | null;
  teamId: number | null;
  gameId: number | null;
  /** a recap's game version, for its score picture */
  gameVersion: number | null;
  team: TeamLite | null;
}

export interface NewsQuery {
  /** a team's stories and the recaps of its games */
  teamId?: number | null;
  /** story | recap */
  kind?: 'story' | 'recap' | null;
  limit?: number;
  offset?: number;
}

const visible = () => and(eq(news.status, 'published'), lte(news.publishedAt, sql`now()`));

/** Published stories, newest first. Scheduled ones appear within a minute of their time. */
export function newsList(leagueId: number, q: NewsQuery = {}): Promise<NewsItem[]> {
  const limit = Math.min(Math.max(q.limit ?? 12, 1), 100);
  const offset = Math.max(q.offset ?? 0, 0);
  const key = `news:${leagueId}:${q.teamId ?? ''}:${q.kind ?? ''}:${limit}:${offset}`;
  return cached(key, [scopes.league(leagueId)], async () => {
    const g = alias(games, 'g');
    const where: SQL[] = [eq(news.leagueId, leagueId), visible()!];
    if (q.kind) where.push(eq(news.kind, q.kind));
    if (q.teamId) where.push(or(eq(news.teamId, q.teamId), eq(g.homeTeamId, q.teamId), eq(g.awayTeamId, q.teamId))!);
    const rows = await db.select({
      id: news.id, slug: news.slug, title: news.title, summary: news.summary, imageKey: news.imageKey, author: news.author,
      kind: news.kind, featured: news.featured, publishedAt: news.publishedAt, teamId: news.teamId, gameId: news.gameId, gameVersion: g.version,
    }).from(news).leftJoin(g, eq(g.id, news.gameId)).where(and(...where))
      .orderBy(desc(news.publishedAt), desc(news.id)).limit(limit).offset(offset);
    const tm = await leagueTeams(leagueId);
    return rows.map(r => {
      const t = r.teamId ? tm.get(r.teamId) : undefined;
      return {
        ...r,
        team: t ? { id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey } : null,
      };
    });
  }, 60_000);
}

/** Whether the league has any published recaps (for the Stories / Recaps choice). */
export function hasRecaps(leagueId: number): Promise<boolean> {
  return cached(`news:hasrecaps:${leagueId}`, [scopes.league(leagueId)], async () => {
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(news).where(and(eq(news.leagueId, leagueId), eq(news.kind, 'recap'), visible()));
    return (r?.n ?? 0) > 0;
  }, 60_000);
}

/** A story by its address. `live` is false for a draft or a story scheduled for later. */
export async function newsStory(leagueId: number, slug: string): Promise<{ story: NewsRow; live: boolean } | null> {
  if (!slug || slug.length > 200) return null;
  const [row] = await db.select().from(news).where(and(eq(news.leagueId, leagueId), eq(news.slug, slug))).limit(1);
  if (!row) return null;
  const live = row.status === 'published' && !!row.publishedAt && row.publishedAt.getTime() <= Date.now();
  return { story: row, live };
}

/** The published recap of a game, if the site has one. */
export async function recapFor(leagueId: number, gameId: number): Promise<Pick<NewsRow, 'slug' | 'title' | 'summary'> | null> {
  return cached(`recap:${gameId}`, [scopes.league(leagueId), scopes.game(gameId)], async () => {
    const [row] = await db.select({ slug: news.slug, title: news.title, summary: news.summary }).from(news)
      .where(and(eq(news.leagueId, leagueId), eq(news.gameId, gameId), eq(news.kind, 'recap'), visible()))
      .orderBy(desc(news.publishedAt)).limit(1);
    return row ?? null;
  }, 60_000);
}
