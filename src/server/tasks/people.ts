// Background jobs and game-event listeners of the people module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import { news } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { defineJob } from '@/lib/jobs';

// ---------------------------------------------------------------------------------------------
// Scheduled stories go live: the site's cached news is dropped at the story's time.
// ---------------------------------------------------------------------------------------------

defineJob<{ leagueId: number; newsId: number; at: string }>({
  name: 'people.news-live',
  retryLimit: 2,
  async run({ leagueId, newsId }) {
    const [n] = await db.select({ status: news.status, publishedAt: news.publishedAt }).from(news)
      .where(and(eq(news.id, newsId), eq(news.leagueId, leagueId))).limit(1);
    // moved, unpublished or deleted since: its own save cleared the cache already
    if (!n || n.status !== 'published' || !n.publishedAt || n.publishedAt.getTime() > Date.now() + 5_000) return;
    invalidateLeague(leagueId);
  },
});

/** The safety net: stories whose time came in the last few minutes, if a delayed job was lost. */
defineJob({
  name: 'people.news-due',
  cron: '*/5 * * * *',
  retryLimit: 0,
  async run() {
    const rows = await db.selectDistinct({ leagueId: news.leagueId }).from(news).where(and(
      eq(news.status, 'published'), lte(news.publishedAt, sql`now()`), gt(news.publishedAt, sql`now() - interval '6 minutes'`),
    ));
    for (const r of rows) invalidateLeague(r.leagueId);
  },
});
