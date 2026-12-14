import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, eq, inArray } from 'drizzle-orm';
import { Ban, Check, CheckCircle2, Circle, RotateCcw, Trash2, Unlock, X } from 'lucide-react';
import { HistoryList } from '@/components/people/HistoryList';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { gameEvents, games } from '@/db/schema';
import { formatDay, formatStamp, formatTime } from '@/lib/dates';
import { mmss, periodLabel } from '@/lib/hockey/format';
import { idOf, teamsOffice } from '@/lib/people/context';
import { getSuspension, leagueTeams, teamAbbr, teamFormOptions, teamLabel } from '@/lib/people/discipline';
import { historyPage, NO_FILTER } from '@/lib/people/history';
import { STATE_LABEL } from '@/lib/people/suspensions';
import { confirmSuspension, deleteSuspension, dismissSuspension, endSuspension, reinstateSuspension, saveSuspension } from '../../actions';
import { SuspensionForm } from '../../SuspensionForm';

export const metadata: Metadata = { title: 'Suspension' };

const TONE = { active: 'red', upcoming: 'amber', served: 'green', lifted: 'blue', rescinded: 'neutral', pending: 'purple' } as const;

export default async function SuspensionPage({ params }: PageProps<'/office/[league]/discipline/suspensions/[id]'>) {
  const { league: slug, id: raw } = await params;
  const o = await teamsOffice(slug);
  const id = idOf(raw);
  const s = id ? await getSuspension(o.league.id, id) : null;
  // team managers read their own teams' suspensions (not automatic ones waiting for the office); only the league changes them
  if (!s || (!o.isAdmin && (s.state === 'pending' || (!o.teamIds.includes(s.teamId) && !o.teamIds.includes(s.servingTeamId))))) notFound();
  const teamMap = await leagueTeams(o.league.id);
  const abbr = (tid: number) => teamAbbr(teamMap.get(tid));
  const gameIds = [...new Set([...(s.gameId ? [s.gameId] : []), ...s.covered.map(g => g.id)])];
  const [gameRows, ev, opts, log] = await Promise.all([
    gameIds.length ? db.select({ id: games.id, date: games.date, time: games.time, home: games.homeTeamId, away: games.awayTeamId, status: games.status, homeScore: games.homeScore, awayScore: games.awayScore })
      .from(games).where(and(eq(games.leagueId, o.league.id), inArray(games.id, gameIds))) : Promise.resolve([]),
    s.eventId ? db.select({ infraction: gameEvents.infraction, pim: gameEvents.pim, period: gameEvents.period, elapsed: gameEvents.elapsed })
      .from(gameEvents).where(eq(gameEvents.id, s.eventId)).limit(1).then(r => r[0] ?? null) : Promise.resolve(null),
    teamFormOptions(o.league.id, s.teamId),
    historyPage(o.league, { ...NO_FILTER, thing: { table: 'suspensions', id: String(s.id) } }, { limit: 6 }),
  ]);
  const gm = new Map(gameRows.map(g => [g.id, g]));
  const incident = s.gameId ? gm.get(s.gameId) : null;
  const matchup = (g: { home: number; away: number }) => `${abbr(g.away)} at ${abbr(g.home)}`;
  const person = s.playerId ? `player:${s.playerId}` : s.staffId ? `staff:${s.staffId}` : 'other';
  const people = opts.people.some(p => p.value === person) || person === 'other'
    ? opts.people
    : [{ value: person, label: s.personName, group: 'Now' }, ...opts.people];
  const b = `${o.base}/discipline`;

  return (
    <>
      <PageHeader
        eyebrow="Suspension"
        title={s.who}
        crumbs={[...(o.isAdmin ? [{ label: 'Discipline', href: b }] : []), { label: 'Suspensions', href: `${b}/suspensions` }, { label: s.personName }]}
        subtitle={`${teamLabel(teamMap.get(s.teamId))} · ${s.infraction}`}
      />
      {s.state === 'pending' && (
        <Notice tone="info" className="mb-4" title="Waiting for you to confirm it">
          {s.notes || 'An automatic rule'} made this suspension. It doesn’t count and the site doesn’t show it until you confirm it, and {s.personName} may play meanwhile.
          Confirmed, it counts from the next game, its team’s managers hear about it, and it shows on the site.
        </Notice>
      )}
      {s.state === 'rescinded' && <Notice tone="warning" className="mb-4">Rescinded: it doesn’t count, and the site doesn’t show it.{s.endNote ? ` “${s.endNote}”` : ''}</Notice>}
      {s.state === 'lifted' && <Notice tone="info" className="mb-4">Lifted {s.endedAt ? formatStamp(s.endedAt, o.league.timezone) : ''}: games after that don’t count.{s.endNote ? ` “${s.endNote}”` : ''}</Notice>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardBody className="grid gap-4 sm:grid-cols-[1fr_1fr_1.3fr]">
              <div>
                <p className="eyebrow">Status</p>
                <p className="mt-1"><Badge tone={TONE[s.state]}>{STATE_LABEL[s.state]}</Badge></p>
                <p className="mt-1 text-sm text-slate-700">{s.progressText}</p>
              </div>
              <div>
                <p className="eyebrow">Length</p>
                <p className="mt-1 font-semibold text-slate-900">{s.lengthText}</p>
                <p className="text-sm text-slate-600">From {formatDay(s.startDate, 'medium')}</p>
              </div>
              <div>
                <p className="eyebrow">Given in</p>
                {incident ? (
                  <>
                    <p className="mt-1 font-semibold text-slate-900">{matchup(incident)}, {formatDay(incident.date)}</p>
                    {ev && <p className="text-sm text-slate-600">{ev.infraction}{ev.pim ? `, ${ev.pim} min` : ''} · {periodLabel(ev.period, o.league.rules.periods.count)} {mmss(ev.elapsed)}</p>}
                  </>
                ) : <p className="mt-1 text-sm text-slate-600">Not in a game</p>}
              </div>
              <div className="flex flex-wrap gap-1.5 sm:col-span-3">
                {s.state === 'pending' ? <Badge>Office only until confirmed</Badge> : s.public ? <Badge tone="green">Shown on the site</Badge> : <Badge>Office only</Badge>}
                {s.ruleId != null && o.isAdmin && <Link href={`${b}/rules`} className="rounded-full focus-visible:outline-2"><Badge tone="purple">Automatic</Badge></Link>}
                {s.servedAdjust > 0 && <Badge tone="blue">{s.servedAdjust} served elsewhere</Badge>}
                {s.moves.map(m => <Badge key={m.fromDate} tone="purple">With {abbr(m.teamId)} from {formatDay(m.fromDate, 'day')} (trade)</Badge>)}
              </div>
              {s.notes && <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700 sm:col-span-3"><b className="text-slate-900">Office notes:</b> {s.notes}</p>}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Games it covers" subtitle="From the schedule: a final game counts as served. Postponed, cancelled and exhibition games don’t count." />
            {s.covered.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-slate-600">{s.state === 'rescinded' ? 'None: it was rescinded.' : s.state === 'pending' ? 'None until it is confirmed.' : 'No league games in its window yet. They show here once they are on the schedule.'}</p>
            ) : (
              <ol className="divide-y divide-slate-100">
                {s.covered.map(c => {
                  const g = gm.get(c.id);
                  return (
                    <li key={c.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
                      {c.served ? <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-label="Served" /> : <Circle className="size-4 shrink-0 text-slate-300" aria-label="To play" />}
                      <span className="w-20 shrink-0 font-medium text-slate-500">{s.kind === 'games' ? `Game ${c.nth}` : formatDay(c.date, 'day')}</span>
                      <span className="min-w-0 flex-1 truncate text-slate-800">
                        {g ? matchup(g) : 'A game'} · {formatDay(c.date)}{!c.served && g?.time ? `, ${formatTime(g.time)}` : ''}
                        {c.teamId !== s.teamId && <span className="text-slate-500"> (with {abbr(c.teamId)})</span>}
                      </span>
                      <span className="shrink-0 text-xs text-slate-500">{c.served ? 'Served' : g?.status === 'live' ? 'On now' : 'To play'}</span>
                    </li>
                  );
                })}
              </ol>
            )}
            {s.carriesOver && (
              <p className="border-t border-slate-100 px-5 py-3 text-sm text-amber-700">
                {s.remaining! - s.covered.filter(c => !c.served).length} more game{s.remaining! - s.covered.filter(c => !c.served).length === 1 ? '' : 's'} than the schedule has left: the rest carry over to the playoffs or next season.
              </p>
            )}
          </Card>

          {o.isAdmin && <Card>
            <details>
              <summary className="cursor-pointer px-5 py-4 font-display text-sm font-bold uppercase tracking-wide text-slate-900">Change the suspension</summary>
              <div className="border-t border-slate-100 p-5">
                <SuspensionForm
                  action={saveSuspension.bind(null, o.league.slug, s.id)}
                  values={{
                    teamId: s.teamId, person, personName: s.personName, personRole: s.personRole, infraction: s.infraction, gameId: s.gameId,
                    eventId: s.eventId, startDate: s.startDate, kind: s.kind, games: s.games, servedAdjust: s.servedAdjust, endDate: s.endDate,
                    public: s.public, notes: s.notes,
                  }}
                  people={people}
                  games={opts.games}
                  teams={[...teamMap.values()].map(t => ({ id: t.id, name: teamLabel(t) }))}
                  abbr={Object.fromEntries([...teamMap.values()].map(t => [t.id, teamAbbr(t)]))}
                  submit="Save"
                />
              </div>
            </details>
          </Card>}
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {o.isAdmin && <Card>
            <CardHeader title={s.status === 'pending' ? 'Confirm or dismiss it' : 'End it'} />
            <CardBody className="grid gap-4">
              {s.status === 'pending' ? (
                <>
                  <form action={confirmSuspension.bind(null, o.league.slug, s.id, 'detail')} className="grid gap-2">
                    <p className="text-sm text-slate-600"><b className="text-slate-900">Confirm</b>: it is in effect from the next game and shows on the site.</p>
                    <div><SubmitButton icon={<Check className="size-4" />}>Confirm the suspension</SubmitButton></div>
                  </form>
                  <form action={dismissSuspension.bind(null, o.league.slug, s.id, 'detail')} className="grid gap-2 border-t border-slate-100 pt-4">
                    <p className="text-sm text-slate-600"><b className="text-slate-900">Dismiss</b>: no suspension. It stays in the list as dismissed, and the rule won’t make it again.</p>
                    <div><SubmitButton variant="secondary" icon={<X className="size-4" />} confirm={`Dismiss ${s.personName}’s automatic suspension?`}>Dismiss it</SubmitButton></div>
                  </form>
                </>
              ) : s.status === 'active' ? (
                <>
                  {s.state !== 'served' && <form action={endSuspension.bind(null, o.league.slug, s.id, 'lifted')} className="grid gap-2">
                    <p className="text-sm text-slate-600"><b className="text-slate-900">Lift</b>: the person may play from now on; games already missed stay counted.</p>
                    <div className="flex gap-2">
                      <Input name="endNote" placeholder="Why (optional)" aria-label="Why it is lifted" maxLength={300} className="min-w-0 flex-1" />
                      <SubmitButton variant="secondary" icon={<Unlock className="size-4" />}>Lift</SubmitButton>
                    </div>
                  </form>}
                  <form action={endSuspension.bind(null, o.league.slug, s.id, 'rescinded')} className={s.state === 'served' ? 'grid gap-2' : 'grid gap-2 border-t border-slate-100 pt-4'}>
                    <p className="text-sm text-slate-600"><b className="text-slate-900">Rescind</b>: it was a mistake. Nothing counts and the site stops showing it.</p>
                    <div className="flex gap-2">
                      <Input name="endNote" placeholder="Why (optional)" aria-label="Why it is rescinded" maxLength={300} className="min-w-0 flex-1" />
                      <SubmitButton variant="secondary" icon={<Ban className="size-4" />} confirm={`Rescind ${s.personName}’s suspension?`}>Rescind</SubmitButton>
                    </div>
                  </form>
                </>
              ) : (
                <form action={reinstateSuspension.bind(null, o.league.slug, s.id)} className="grid gap-2">
                  <p className="text-sm text-slate-600">It is {s.status}. Put it back in effect?</p>
                  <div><SubmitButton variant="secondary" icon={<RotateCcw className="size-4" />}>Put back in effect</SubmitButton></div>
                </form>
              )}
              <form action={deleteSuspension.bind(null, o.league.slug, s.id)} className="border-t border-slate-100 pt-4">
                <p className="mb-2 text-sm text-slate-600">Delete it only if it was entered by mistake: the change history keeps a record.</p>
                <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete ${s.personName}’s suspension? This can’t be undone.`}>Delete</SubmitButton>
              </form>
            </CardBody>
          </Card>}

          {o.isAdmin && <Card className="overflow-hidden">
            <CardHeader title="Its history" action={<Link href={`${o.base}/history?thing=suspensions:${s.id}`} className="text-sm font-medium text-brand hover:underline">Everything</Link>} />
            {log.saves.length ? <HistoryList saves={log.saves} tz={o.league.timezone} compact /> : <p className="px-5 py-4 text-sm text-slate-600">No changes recorded yet.</p>}
          </Card>}
        </div>
      </div>
    </>
  );
}
