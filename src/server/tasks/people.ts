// Background jobs and game-event listeners of the people module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import { news } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { onGameEvent } from '@/lib/game-events';
import { defineJob, enqueue } from '@/lib/jobs';
import { applySuspensionRules, recentlyOfficialGames } from '@/lib/people/auto-suspensions';
import { sendDailyReports } from '@/lib/people/daily-report';
import { reviewAlert, sweepOfficeAlerts } from '@/lib/people/staff-alerts';
import { suggestDueStars } from '@/lib/people/stars';
import { settleWaivers } from '@/lib/people/waivers';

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

// ---------------------------------------------------------------------------------------------
// Discipline: a penalty for the review list (a misconduct, a length or infraction the league marked
// for review, or more minutes than its threshold) is on the list as soon as it is recorded. The
// league's admins hear about it half a minute later, if it is still there then: a penalty taken
// back, or changed so it no longer needs a look, is never told; one changed so it now does, is.
// ---------------------------------------------------------------------------------------------

onGameEvent('people.discipline', async e => {
  if ((e.kind !== 'penalty' && e.kind !== 'edit') || !e.eventId) return;
  await enqueue('people.review-alert', { leagueId: e.leagueId, eventId: e.eventId }, { delaySec: 30, singletonKey: `review:${e.eventId}` });
});

defineJob<{ leagueId: number; eventId: number }>({
  name: 'people.review-alert',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ leagueId, eventId }) {
    await reviewAlert(leagueId, eventId);
  },
});

// ---------------------------------------------------------------------------------------------
// League office alerts (trades, waivers, suspensions), worked out from what changed: every minute,
// and right after the waivers job changes something.
// ---------------------------------------------------------------------------------------------

defineJob<{ leagueId?: number }>({
  name: 'people.office-alerts',
  cron: '* * * * *',
  retryLimit: 0,
  async run(data) {
    await sweepOfficeAlerts(new Date(), data?.leagueId ?? null);
  },
});

// The daily report: each league's goes at its hour, once a day per person, on days with news.
defineJob({
  name: 'people.daily-report',
  cron: '*/15 * * * *',
  retryLimit: 0,
  async run() {
    await sendDailyReports();
  },
});

// ---------------------------------------------------------------------------------------------
// Waivers: when claims close, a player with claims goes to the league to decide; a player nobody
// claimed is released. The office pages do the same when they open.
// ---------------------------------------------------------------------------------------------

defineJob({
  name: 'people.waivers',
  cron: '*/5 * * * *',
  retryLimit: 0,
  async run() {
    for (const leagueId of await settleWaivers(null)) {
      invalidateLeague(leagueId);
      await sweepOfficeAlerts(new Date(), leagueId);
    }
  },
});

// ---------------------------------------------------------------------------------------------
// Players of the week and month: the week (Monday to Sunday) and the month that just ended are
// picked from the stats for each league's office to approve, and kept up to date with games scored
// late until it does. The league's admins hear when a period's picks are ready.
// ---------------------------------------------------------------------------------------------

defineJob({
  name: 'people.stars',
  cron: '41 */3 * * *',
  retryLimit: 0,
  async run() {
    await suggestDueStars();
  },
});

// ---------------------------------------------------------------------------------------------
// Automatic suspensions (the league's suspension rules): counted when a game is made final, after
// the same short wait as the final-score email, and again when its result is made official (the
// referee's signature or the office: a sweep, since neither reports a game event). Both safe to
// repeat: a penalty brings at most one suspension per rule.
// ---------------------------------------------------------------------------------------------

onGameEvent('people.auto-suspensions', async e => {
  if (e.kind !== 'final') return;
  await enqueue('people.auto-suspensions', { gameId: e.gameId }, { delaySec: 90, singletonKey: `auto-susp:${e.gameId}` });
});

defineJob<{ gameId: number }>({
  name: 'people.auto-suspensions',
  retryLimit: 2,
  retryDelaySec: 60,
  async run({ gameId }) {
    await applySuspensionRules(gameId);
  },
});

defineJob({
  name: 'people.auto-suspensions-official',
  cron: '*/5 * * * *',
  retryLimit: 0,
  async run() {
    for (const gameId of await recentlyOfficialGames()) {
      try {
        await applySuspensionRules(gameId);
      } catch (err) {
        console.error(`[people.auto-suspensions-official] game ${gameId} failed:`, (err as Error).message);
      }
    }
  },
});
