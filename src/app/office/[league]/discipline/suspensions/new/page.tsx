import type { Metadata } from 'next';
import Link from 'next/link';
import { and, eq } from 'drizzle-orm';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { db } from '@/db';
import { gameEvents, games, incidentReports, rosterEntries, seasons } from '@/db/schema';
import { formatDay, todayIn } from '@/lib/dates';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { adminOffice, idOf } from '@/lib/people/context';
import { leagueTeams, teamAbbr, teamFormOptions, teamLabel } from '@/lib/people/discipline';
import { createSuspension } from '../../actions';
import { SuspensionForm, type SuspensionValues } from '../../SuspensionForm';

export const metadata: Metadata = { title: 'New suspension' };

export default async function NewSuspensionPage({ params, searchParams }: PageProps<'/office/[league]/discipline/suspensions/new'>) {
  const o = await adminOffice((await params).league);
  const sp = await searchParams;
  const q = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const leagueId = o.league.id;
  const teamMap = await leagueTeams(leagueId);
  const v: Partial<SuspensionValues> = { kind: 'games', games: 1, public: true, startDate: todayIn(o.league.timezone) };
  let teamId = idOf(q('team'));
  let from: string | null = null;

  // started from a penalty on the review list
  const eventId = idOf(q('event'));
  if (eventId) {
    const [e] = await db.select({
      id: gameEvents.id, gameId: gameEvents.gameId, teamId: gameEvents.teamId, playerId: gameEvents.playerId, infraction: gameEvents.infraction,
      pim: gameEvents.pim, period: gameEvents.period, elapsed: gameEvents.elapsed, date: games.date,
    }).from(gameEvents).innerJoin(games, eq(games.id, gameEvents.gameId))
      .where(and(eq(gameEvents.id, eventId), eq(gameEvents.leagueId, leagueId), eq(gameEvents.type, 'penalty'))).limit(1);
    if (e) {
      teamId = e.teamId ?? teamId;
      Object.assign(v, { gameId: e.gameId, eventId: e.id, infraction: e.infraction, startDate: e.date, person: e.playerId ? `player:${e.playerId}` : null });
      from = `${e.infraction || 'A penalty'}${e.pim ? `, ${e.pim} min` : ''} · ${periodLabel(e.period, o.league.rules.periods.count)} ${mmss(e.elapsed)}, ${formatDay(e.date, 'medium')}`;
    }
  }
  // started from an incident report
  const reportId = idOf(q('report'));
  if (reportId) {
    const [r] = await db.select({ report: incidentReports, date: games.date }).from(incidentReports).innerJoin(games, eq(games.id, incidentReports.gameId))
      .where(and(eq(incidentReports.id, reportId), eq(incidentReports.leagueId, leagueId))).limit(1);
    if (r) {
      teamId = r.report.teamId ?? teamId;
      Object.assign(v, {
        reportId: r.report.id, gameId: r.report.gameId, eventId: r.report.eventId, infraction: r.report.kind, startDate: r.date,
        person: r.report.playerId ? `player:${r.report.playerId}` : r.report.staffId ? `staff:${r.report.staffId}` : r.report.personName ? 'other' : null,
        personName: r.report.personName,
      });
      from = `${r.report.kind} report by ${r.report.reporter}`;
    }
  }
  // started from a player (their team this season)
  const playerId = idOf(q('player'));
  if (playerId) {
    v.person = `player:${playerId}`;
    if (!teamId) {
      const [r] = await db.select({ teamId: rosterEntries.teamId }).from(rosterEntries)
        .innerJoin(seasons, and(eq(seasons.id, rosterEntries.seasonId), eq(seasons.isCurrent, true)))
        .where(and(eq(rosterEntries.playerId, playerId), eq(rosterEntries.leagueId, leagueId))).limit(1);
      teamId = r?.teamId ?? null;
    }
  }
  const team = teamId ? teamMap.get(teamId) : null;
  const opts = team ? await teamFormOptions(leagueId, team.id) : null;
  const abbr = Object.fromEntries([...teamMap.values()].map(t => [t.id, teamAbbr(t)]));
  const keep = (id: number) => {
    const u = new URLSearchParams();
    u.set('team', String(id));
    if (v.person?.startsWith('player:')) u.set('player', v.person.slice(7));
    return `${o.base}/discipline/suspensions/new?${u}`;
  };

  return (
    <>
      <PageHeader
        title="New suspension"
        crumbs={[{ label: 'Discipline', href: `${o.base}/discipline` }, { label: 'New suspension' }]}
        subtitle="The games are counted from the team’s schedule: nobody has to tick them off."
      />
      {from && <Notice tone="info" className="mb-4">From {from}.</Notice>}
      {!team || !opts ? (
        <Card className="max-w-3xl">
          <CardHeader title="Which team?" subtitle="The suspension is served with this team’s games." />
          <CardBody>
            <div className="grid gap-2 sm:grid-cols-2">
              {[...teamMap.values()].filter(t => t.active).map(t => (
                <Link key={t.id} href={keep(t.id)} className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 text-sm font-medium text-slate-800 hover:border-brand hover:bg-brand/5">
                  {teamLabel(t)} <span className="text-xs font-semibold text-slate-400">{teamAbbr(t)}</span>
                </Link>
              ))}
            </div>
          </CardBody>
        </Card>
      ) : (
        <Card className="max-w-3xl">
          <CardBody>
            <SuspensionForm
              action={createSuspension.bind(null, o.league.slug)}
              values={{ ...v, teamId: team.id }}
              people={opts.people}
              games={opts.games}
              abbr={abbr}
              submit="Suspend"
              teamNote={(
                <p className="text-sm text-slate-600">
                  Team: <b className="text-slate-900">{teamLabel(team)}</b> · <Link href={`${o.base}/discipline/suspensions/new`} className="font-medium text-brand hover:underline">Change</Link>
                </p>
              )}
            />
          </CardBody>
        </Card>
      )}
    </>
  );
}
