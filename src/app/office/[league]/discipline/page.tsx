import type { Metadata } from 'next';
import Link from 'next/link';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { CheckCircle2, FilePlus2, Gavel, ShieldAlert, Undo2 } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { gameEvents, games, incidentReports, penaltyReviews, players, users } from '@/db/schema';
import { addDays, formatDay, relativeTime, todayIn } from '@/lib/dates';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { adminOffice } from '@/lib/people/context';
import { leagueSuspensions, leagueTeams, reviewQueue, teamAbbr } from '@/lib/people/discipline';
import { STATE_LABEL } from '@/lib/people/suspensions';
import { dismissPenalty, undoReview } from './actions';
import { PendingSuspensions } from './PendingSuspensions';
import { disciplineTabs } from './tabs';

export const metadata: Metadata = { title: 'Discipline' };

const STATE_TONE = { active: 'red', upcoming: 'amber', served: 'green', lifted: 'blue', rescinded: 'neutral', pending: 'purple' } as const;

export default async function DisciplinePage({ params }: PageProps<'/office/[league]/discipline'>) {
  const o = await adminOffice((await params).league);
  const league = o.league;
  const since = addDays(todayIn(league.timezone), -21);
  const [queue, all, teamMap, open, reviewed] = await Promise.all([
    reviewQueue(league),
    leagueSuspensions(league.id),
    leagueTeams(league.id),
    db.select().from(incidentReports).where(and(eq(incidentReports.leagueId, league.id), eq(incidentReports.status, 'open')))
      .orderBy(desc(incidentReports.createdAt)).limit(50),
    db.select({
      eventId: penaltyReviews.eventId, note: penaltyReviews.note, at: penaltyReviews.decidedAt, by: users.name,
      infraction: gameEvents.infraction, first: players.firstName, last: players.lastName, teamId: gameEvents.teamId, date: games.date,
    }).from(penaltyReviews)
      .innerJoin(gameEvents, eq(gameEvents.id, penaltyReviews.eventId))
      .innerJoin(games, eq(games.id, gameEvents.gameId))
      .leftJoin(players, eq(players.id, gameEvents.playerId))
      .leftJoin(users, eq(users.id, penaltyReviews.decidedBy))
      .where(and(eq(gameEvents.leagueId, league.id), gte(games.date, since)))
      .orderBy(desc(penaltyReviews.decidedAt)).limit(8),
  ]);
  const abbr = (id: number | null) => teamAbbr(id ? teamMap.get(id) : null);
  const current = all.filter(s => s.current);
  // automatic suspensions waiting for the office, oldest first
  const pending = all.filter(s => s.state === 'pending').sort((a, b) => a.id - b.id);
  const reportGames = open.length
    ? new Map((await db.select({ id: games.id, date: games.date, home: games.homeTeamId, away: games.awayTeamId }).from(games)
      .where(and(eq(games.leagueId, league.id), inArray(games.id, open.map(r => r.gameId))))).map(g => [g.id, g]))
    : new Map<number, { id: number; date: string; home: number; away: number }>();
  const base = `${o.base}/discipline`;
  const periods = league.rules.periods.count;

  return (
    <>
      <PageHeader
        title="Discipline"
        subtitle="Suspensions, the penalties waiting for the league’s decision, and officials’ incident reports. Games served are counted from the schedule."
        actions={(
          <>
            <ButtonLink href={`${base}/reports/new`} variant="secondary" icon={<FilePlus2 className="size-4" />}>File a report</ButtonLink>
            <ButtonLink href={`${base}/suspensions/new`} icon={<Gavel className="size-4" />}>New suspension</ButtonLink>
          </>
        )}
      />
      <SectionTabs tabs={disciplineTabs(o.base, { review: queue.length, reports: open.length, pending: pending.length })} active="overview" />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Serving now" value={current.filter(s => s.state === 'active').length} />
        <Stat label="Starting soon" value={current.filter(s => s.state === 'upcoming').length} />
        <Stat label="To review" value={queue.length} hint="Penalties of the last 60 days" />
        <Stat label="Open reports" value={open.length} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <PendingSuspensions slug={league.slug} base={o.base} list={pending} abbr={id => abbr(id)} from="overview" />
          <Card>
            <CardHeader title="Waiting for review" subtitle={`Penalties of ${league.rules.reviewMinutes} minutes or more, the misconducts, and the lengths and infractions marked for review.`} />
            {queue.length === 0 ? (
              <Empty className="py-10" icon={<CheckCircle2 />} title="Nothing to review">
                Serious penalties show here as soon as the scorekeeper records them. <Link href={`${o.base}/rules/penalties`} className="font-medium text-brand hover:underline">Choose which ones</Link>.
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {queue.map(e => (
                  <li key={e.id} className="px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">
                          {e.who} <span className="font-normal text-slate-500">· {abbr(e.teamId)}</span>
                        </p>
                        <p className="text-sm text-slate-700">
                          {e.infraction || 'Penalty'}{e.pim ? `, ${e.pim} min` : ''}
                          <span className="text-slate-500"> · {periodLabel(e.period, periods)} {mmss(e.elapsed)} vs {abbr(e.opponentId)}, {formatDay(e.date)}</span>
                          {e.gameStatus === 'live' && <Badge tone="red" className="ml-2">Game on now</Badge>}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <ButtonLink href={`${base}/suspensions/new?event=${e.id}`} size="sm" icon={<Gavel className="size-3.5" />}>Suspend</ButtonLink>
                      </div>
                    </div>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-sm font-medium text-slate-600 hover:text-slate-900">No suspension…</summary>
                      <form action={dismissPenalty.bind(null, league.slug, e.id)} className="mt-2 flex flex-wrap items-center gap-2">
                        <Input name="note" placeholder="A note for the file (optional)" aria-label="Note" maxLength={300} className="min-w-0 flex-1 sm:max-w-sm" />
                        <SubmitButton variant="secondary" size="sm">Mark reviewed</SubmitButton>
                      </form>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Serving now and starting soon"
              action={<Link href={`${base}/suspensions`} className="text-sm font-medium text-brand hover:underline">All suspensions</Link>}
            />
            {current.length === 0 ? (
              <Empty className="py-10" icon={<ShieldAlert />} title="Nobody is suspended">A suspension starts from a penalty above, a report, or New suspension.</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {current.map(s => (
                  <li key={s.id}>
                    <Link href={`${base}/suspensions/${s.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold text-slate-900">{s.who} <span className="font-normal text-slate-500">· {abbr(s.servingTeamId)}</span></p>
                        <p className="truncate text-sm text-slate-600">{s.infraction} · {s.lengthText}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <Badge tone={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</Badge>
                        <p className="mt-1 text-xs text-slate-500">{s.progressText}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader
              title="Open incident reports"
              action={<Link href={`${base}/reports`} className="text-sm font-medium text-brand hover:underline">All reports</Link>}
            />
            {open.length === 0 ? (
              <Empty className="py-10" icon={<CheckCircle2 />} title="No open reports">Reports officials send after a game wait here for a decision.</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {open.map(r => {
                  const g = reportGames.get(r.gameId);
                  return (
                    <li key={r.id}>
                      <Link href={`${base}/reports/${r.id}`} className="block px-4 py-3 hover:bg-slate-50 sm:px-5">
                        <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                          {r.personName || (r.teamId ? teamAbbr(teamMap.get(r.teamId)) : 'The game')}
                          <Badge tone="amber">{r.kind}</Badge>
                        </p>
                        <p className="mt-0.5 text-sm text-slate-600">
                          {g ? `${abbr(g.away)} at ${abbr(g.home)}, ${formatDay(g.date)}` : 'A game'} · by {r.reporter} · {relativeTime(r.createdAt)}
                        </p>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          {reviewed.length > 0 && (
            <Card>
              <CardHeader title="Reviewed lately" subtitle="Penalties marked as needing no suspension." />
              <ul className="divide-y divide-slate-100">
                {reviewed.map(r => (
                  <li key={r.eventId} className="flex items-start gap-3 px-4 py-2.5 text-sm sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="text-slate-800">
                        {r.first || r.last ? `${r.first ?? ''} ${r.last ?? ''}`.trim() : 'Bench'} <span className="text-slate-500">· {abbr(r.teamId)} · {r.infraction} · {formatDay(r.date)}</span>
                      </p>
                      <p className="text-xs text-slate-500">{r.by ? `${r.by}, ` : ''}{relativeTime(r.at)}{r.note ? ` · “${r.note}”` : ''}</p>
                    </div>
                    <form action={undoReview.bind(null, league.slug, r.eventId)}>
                      <SubmitButton variant="ghost" size="xs" icon={<Undo2 className="size-3.5" />} title="Put it back on the review list">Undo</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
