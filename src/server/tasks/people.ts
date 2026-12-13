// Background jobs and game-event listeners of the people module (defineJob from @/lib/jobs,
// onGameEvent from @/lib/game-events). src/server/jobs.ts imports this file.
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { db } from '@/db';
import { alertsSent, games, news, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { formatDay } from '@/lib/dates';
import { env } from '@/lib/env';
import { onGameEvent } from '@/lib/game-events';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { defineJob } from '@/lib/jobs';
import { sendMail } from '@/lib/mail';
import { leagueAdmins, penaltyToReview } from '@/lib/people/discipline';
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
// for review, or more minutes than its threshold) is on the list as soon as it is recorded; the
// league's admins get one email about it.
// ---------------------------------------------------------------------------------------------

onGameEvent('people.discipline', async e => {
  if (e.kind !== 'penalty' || !e.eventId) return;
  const found = await penaltyToReview(e.leagueId, e.eventId);
  if (!found) return;
  const { league, event: ev } = found;
  const who = ev.first || ev.last ? `${ev.first ?? ''} ${ev.last ?? ''}`.trim() : 'A bench penalty';
  const [g] = await db.select({ date: games.date, home: games.homeTeamId, away: games.awayTeamId }).from(games).where(eq(games.id, ev.gameId)).limit(1);
  if (!g) return;
  const names = new Map((await db.select({ id: teams.id, abbr: teams.abbr, name: teams.name }).from(teams)
    .where(inArray(teams.id, [g.home, g.away]))).map(t => [t.id, t.abbr || t.name]));
  const team = ev.teamId ? names.get(ev.teamId) ?? '' : '';
  const what = `${ev.infraction || 'Penalty'}${ev.pim ? `, ${ev.pim} min` : ''}`;
  // once per penalty, whatever happens to it next
  const [fresh] = await db.insert(alertsSent).values({
    key: `discipline-review:${ev.id}`, leagueId: league.id, kind: 'discipline-review', title: `${who}: ${what}`, gameId: ev.gameId,
  }).onConflictDoNothing().returning({ key: alertsSent.key });
  if (!fresh) return;
  const admins = await leagueAdmins(league.id);
  for (const a of admins) {
    await sendMail({
      to: a.email, userId: a.id, leagueId: league.id, kind: 'discipline',
      subject: `Penalty to review: ${who}${team ? ` (${team})` : ''}, ${ev.infraction || 'penalty'}`,
      heading: 'A penalty needs the league’s decision',
      lines: [
        `${who}${team ? ` (${team})` : ''}: ${what}, ${periodLabel(ev.period, league.rules.periods.count)} ${mmss(ev.elapsed)} of ${names.get(g.away) ?? '?'} at ${names.get(g.home) ?? '?'}, ${formatDay(g.date, 'medium')}.`,
        'It is on the review list: suspend, or mark it as needing no suspension.',
      ],
      button: { label: 'Open the review list', url: `${env.appUrl}/office/${league.slug}/discipline` },
    });
  }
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
    for (const leagueId of await settleWaivers(null)) invalidateLeague(leagueId);
  },
});
