// What each automatic post says, links to and shows: a final score with the score picture, a story
// with its photo (a recap with the score picture), the players of the week with their picture, and
// a test post. Pictures are served from the platform's own address, as JPEGs (Instagram takes
// nothing else): a post's imageUrl is always a public JPEG, or nothing. Posts are in the league's
// language (the pictures too: src/lib/site/share-image.tsx, src/lib/social/stars-image.tsx).
import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { games, news, teams } from '@/db/schema';
import { finalStory } from '@/lib/accounts/alerts';
import { env } from '@/lib/env';
import { translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';
import { leagueAbsoluteUrl, type League } from '@/lib/leagues';
import type { StarPeriod } from '@/lib/people/star-rules';
import { approvedStars, periodPicks } from '@/lib/people/stars';
import { periodNameIn, slotLabel, starShortIn, starsTitle } from '@/lib/site/star-text';
import { scorePictureJpeg, starsPictureUrl } from './pictures';
import { finalText, starsText, storyText, testText } from './rules';

export interface PostContent {
  text: string;
  link: string | null;
  /** a public JPEG address, or none */
  imageUrl: string | null;
}

const isJpegKey = (key: string | null | undefined) => !!key && /\.jpe?g$/i.test(key);

export interface FinalPost {
  date: string;
  content: PostContent;
}

/** A final score: who won, how, who scored, the score picture. Null unless the game is final. */
export async function finalContent(league: League, gameId: number): Promise<FinalPost | null> {
  const [g] = await db.select().from(games).where(and(eq(games.id, gameId), eq(games.leagueId, league.id))).limit(1);
  if (!g || g.status !== 'final') return null;
  const ts = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr }).from(teams).where(inArray(teams.id, [g.homeTeamId, g.awayTeamId]));
  const home = ts.find(t => t.id === g.homeTeamId);
  const away = ts.find(t => t.id === g.awayTeamId);
  if (!home || !away) return null;
  const t = translator(leagueLocale(league.settings));
  const f = await finalStory({ g, home, away, league, venue: null }, t);
  const text = finalText({
    home, away, homeScore: g.homeScore, awayScore: g.awayScore, finalType: g.finalType, playoff: g.gameType === 'playoff',
    decider: f.lines[0] ?? null, scorers: f.scorers,
  }, t);
  return {
    date: g.date,
    content: { text, link: await leagueAbsoluteUrl(league, `/games/${g.id}`), imageUrl: scorePictureJpeg(g.id, g.version) },
  };
}

export interface StoryPost {
  /** recap: a game's story (posted by the accounts that post recaps) */
  kind: 'news' | 'recap';
  teamId: number | null;
  live: boolean;
  publishedAt: Date | null;
  content: PostContent;
}

/** A story: its headline and summary, its address on the league's site, its photo when it's a JPEG. */
export async function storyContent(league: League, newsId: number, now = Date.now()): Promise<StoryPost | null> {
  const [n] = await db.select().from(news).where(and(eq(news.id, newsId), eq(news.leagueId, league.id))).limit(1);
  if (!n) return null;
  let imageUrl: string | null = null;
  if (isJpegKey(n.imageKey)) imageUrl = `${env.appUrl}/media/${n.imageKey!.replace(/^\/+/, '')}`;
  else if (!n.imageKey && n.kind === 'recap' && n.gameId) {
    const [g] = await db.select({ version: games.version }).from(games).where(eq(games.id, n.gameId)).limit(1);
    if (g) imageUrl = scorePictureJpeg(n.gameId, g.version);
  }
  return {
    kind: n.kind === 'recap' ? 'recap' : 'news',
    teamId: n.teamId,
    live: n.status === 'published' && !!n.publishedAt && n.publishedAt.getTime() <= now,
    publishedAt: n.publishedAt,
    content: { text: storyText(n), link: await leagueAbsoluteUrl(league, `/news/${encodeURIComponent(n.slug)}`), imageUrl },
  };
}

export interface StarsPost {
  end: string;
  content: PostContent;
}

/** The approved players of a week or month, with their picture. Null until the office approves them. */
export async function starsContent(league: League, period: StarPeriod, start: string): Promise<StarsPost | null> {
  const rows = await periodPicks(league.id, period, start);
  const approved = rows.find(r => r.approvedAt)?.approvedAt;
  if (!approved) return null;
  const shown = (await approvedStars(league, period, rows[0].seasonId)).find(p => p.start === start);
  if (!shown?.picks.length) return null;
  const t = translator(leagueLocale(league.settings));
  const text = starsText({
    title: starsTitle(t, period),
    name: periodNameIn(t, period, shown.start, shown.end),
    picks: shown.picks.map(p => ({ slot: slotLabel(t, p.slot), name: p.name, team: p.team ? p.team.name : null, line: starShortIn(t, p.line) })),
  });
  return {
    end: shown.end,
    content: {
      text,
      link: await leagueAbsoluteUrl(league, period === 'month' ? '/players-of-the-week?period=month' : '/players-of-the-week'),
      imageUrl: starsPictureUrl(league.slug, period, start, { jpeg: true, version: approved.getTime(), absolute: true }),
    },
  };
}

/** A test post: says what the account will post, with the latest final score's picture when there is one. */
export async function testContent(league: League): Promise<PostContent> {
  const [g] = await db.select({ id: games.id, version: games.version }).from(games)
    .where(and(eq(games.leagueId, league.id), eq(games.status, 'final'))).orderBy(desc(games.date), desc(games.id)).limit(1);
  return { text: testText(league.name, translator(leagueLocale(league.settings))), link: await leagueAbsoluteUrl(league), imageUrl: g ? scorePictureJpeg(g.id, g.version) : null };
}
