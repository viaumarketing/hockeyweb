// When each kind of post goes out: a game going final, a story going live, a recap published, the
// players of the week approved. The jobs in src/server/tasks/social.ts call these; each queues a
// post on every account of the league that posts the kind (posts.ts sends them). Only fresh things
// go out by themselves: not a story from last month that someone edited, not a game entered late.
import 'server-only';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { db } from '@/db';
import { news, recaps, socialAccounts } from '@/db/schema';
import { leaguePlanState } from '@/lib/billing/standing';
import { addDays, todayIn } from '@/lib/dates';
import { getGame } from '@/lib/hockey/queries';
import { getLeagueById, type League } from '@/lib/leagues';
import type { StarPeriod } from '@/lib/people/star-rules';
import { finalContent, starsContent, storyContent } from './content';
import { queuePosts, resendStale } from './posts';
import { FRESH, postsKind, refs, type AutoKind } from './rules';

/** The league, when it posts at all: running, with its site up, and an account that posts this kind. */
async function postingLeague(leagueId: number, kind: AutoKind): Promise<League | null> {
  const accounts = await db.select({ posts: socialAccounts.posts }).from(socialAccounts)
    .where(and(eq(socialAccounts.leagueId, leagueId), eq(socialAccounts.status, 'active'), isNull(socialAccounts.teamId)));
  if (!accounts.some(a => postsKind(a.posts, kind))) return null;
  const league = await getLeagueById(leagueId);
  if (!league || league.status !== 'active') return null;
  if ((await leaguePlanState(league.id)).standing.sitePaused) return null;
  return league;
}

/** A final score, for a game played today or yesterday. */
export async function queueFinal(gameId: number, now = Date.now()): Promise<number> {
  const g = await getGame(gameId);
  if (!g || g.status !== 'final') return 0;
  const league = await postingLeague(g.leagueId, 'final');
  if (!league) return 0;
  const today = todayIn(league.timezone, now);
  if (g.date > today || g.date < addDays(today, -FRESH.gameDays)) return 0;
  const f = await finalContent(league, g.id);
  return f ? queuePosts(league.id, 'final', refs.game(g.id), f.content) : 0;
}

/** A league story (or a recap) that went live in the last two hours. */
export async function queueStory(newsId: number, now = Date.now()): Promise<number> {
  const [n] = await db.select({ leagueId: news.leagueId, kind: news.kind, teamId: news.teamId }).from(news).where(eq(news.id, newsId)).limit(1);
  if (!n || n.teamId) return 0;
  const kind: AutoKind = n.kind === 'recap' ? 'recap' : 'news';
  const league = await postingLeague(n.leagueId, kind);
  if (!league) return 0;
  const s = await storyContent(league, newsId, now);
  if (!s?.live || s.teamId || !s.publishedAt || now - s.publishedAt.getTime() > FRESH.storyMs) return 0;
  return queuePosts(league.id, s.kind, refs.news(newsId), s.content);
}

/** A game's recap, when it's published. */
export async function queueRecap(gameId: number, now = Date.now()): Promise<number> {
  const [r] = await db.select({ newsId: recaps.newsId }).from(recaps).where(eq(recaps.gameId, gameId)).limit(1);
  return r?.newsId ? queueStory(r.newsId, now) : 0;
}

/** The players of a week or month the office approved, for one that ended in the last two weeks. */
export async function queueStars(leagueId: number, period: StarPeriod, start: string, now = Date.now()): Promise<number> {
  const league = await postingLeague(leagueId, 'stars');
  if (!league) return 0;
  const s = await starsContent(league, period, start);
  if (!s || s.end < addDays(todayIn(league.timezone, now), -FRESH.starsDays)) return 0;
  return queuePosts(league.id, 'stars', refs.stars(period, start), s.content);
}

/**
 * Every few minutes: stories that went live lately without a post (published from a game's page,
 * or at the time they were scheduled for), and posts a lost job left waiting.
 */
export async function sweep(now = Date.now()): Promise<{ stories: number; resent: number }> {
  const live = await db.selectDistinct({ id: news.id }).from(news)
    .innerJoin(socialAccounts, and(eq(socialAccounts.leagueId, news.leagueId), eq(socialAccounts.status, 'active')))
    .where(and(eq(news.status, 'published'), isNull(news.teamId), gte(news.publishedAt, new Date(now - 20 * 60_000)), lte(news.publishedAt, new Date(now))));
  let stories = 0;
  for (const s of live) {
    try {
      stories += await queueStory(s.id, now);
    } catch (err) {
      console.error(`[social] story ${s.id}:`, (err as Error).message);
    }
  }
  return { stories, resent: await resendStale(now) };
}
