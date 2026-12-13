import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, eq } from 'drizzle-orm';
import { CheckCircle2, Gavel, RotateCcw, Trash2 } from 'lucide-react';
import { HistoryList } from '@/components/people/HistoryList';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Textarea } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { games, incidentReports, users } from '@/db/schema';
import { formatDay, formatStamp } from '@/lib/dates';
import { adminOffice, idOf } from '@/lib/people/context';
import { leagueTeams, teamAbbr, teamLabel } from '@/lib/people/discipline';
import { historyPage, NO_FILTER } from '@/lib/people/history';
import { REPORT_DECISIONS } from '@/lib/people/suspensions';
import { closeReport, deleteReport, reopenReport } from '../../actions';

export const metadata: Metadata = { title: 'Incident report' };

export default async function ReportPage({ params }: PageProps<'/office/[league]/discipline/reports/[id]'>) {
  const { league: slug, id: raw } = await params;
  const o = await adminOffice(slug);
  const id = idOf(raw);
  const [r] = id ? await db.select().from(incidentReports).where(and(eq(incidentReports.id, id), eq(incidentReports.leagueId, o.league.id))).limit(1) : [];
  if (!r) notFound();
  const [teamMap, [game], [decider], [filer], log] = await Promise.all([
    leagueTeams(o.league.id),
    db.select().from(games).where(eq(games.id, r.gameId)).limit(1),
    r.decidedBy ? db.select({ name: users.name }).from(users).where(eq(users.id, r.decidedBy)).limit(1) : Promise.resolve([]),
    r.createdBy ? db.select({ name: users.name }).from(users).where(eq(users.id, r.createdBy)).limit(1) : Promise.resolve([]),
    historyPage(o.league, { ...NO_FILTER, thing: { table: 'incident_reports', id: String(r.id) } }, { limit: 6 }),
  ]);
  const abbr = (tid: number) => teamAbbr(teamMap.get(tid));
  const about = r.personName || (r.teamId ? teamLabel(teamMap.get(r.teamId)) : 'the game');
  const b = `${o.base}/discipline`;
  return (
    <>
      <PageHeader eyebrow="Incident report" title={`${r.kind}: ${about}`}
        crumbs={[{ label: 'Discipline', href: b }, { label: 'Incident reports', href: `${b}/reports` }, { label: r.kind }]}
        subtitle={game ? `${abbr(game.awayTeamId)} at ${abbr(game.homeTeamId)}, ${formatDay(game.date, 'medium')}` : undefined} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardBody>
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div><dt className="eyebrow">Written by</dt><dd className="mt-1 text-slate-900">{r.reporter}</dd></div>
                <div><dt className="eyebrow">Team</dt><dd className="mt-1 text-slate-900">{r.teamId ? teamLabel(teamMap.get(r.teamId)) : 'Both, or neither'}</dd></div>
                <div><dt className="eyebrow">Filed</dt><dd className="mt-1 text-slate-900">{formatStamp(r.createdAt, o.league.timezone)}{filer ? ` by ${filer.name}` : ''}</dd></div>
              </dl>
              <div className="mt-5 whitespace-pre-wrap rounded-lg bg-slate-50 p-4 text-[15px] leading-relaxed text-slate-800 ring-1 ring-slate-200">{r.body}</div>
            </CardBody>
          </Card>
          <Card className="overflow-hidden">
            <CardHeader title="Its history" action={<Link href={`${o.base}/history?thing=incident_reports:${r.id}`} className="text-sm font-medium text-brand hover:underline">Everything</Link>} />
            {log.saves.length ? <HistoryList saves={log.saves} tz={o.league.timezone} compact /> : <p className="px-5 py-4 text-sm text-slate-600">No changes recorded yet.</p>}
          </Card>
        </div>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader title="Decision" />
            <CardBody className="grid gap-4">
              {r.status === 'open' ? (
                <>
                  <ButtonLink href={`${b}/suspensions/new?report=${r.id}`} icon={<Gavel className="size-4" />}>Suspend someone</ButtonLink>
                  <form action={closeReport.bind(null, o.league.slug, r.id)} className="grid gap-3 border-t border-slate-100 pt-4">
                    <fieldset className="grid gap-2 text-sm">
                      <legend className="mb-1 font-medium text-slate-700">Or close it</legend>
                      <label className="flex items-center gap-2"><input type="radio" name="decision" value="warning" required className="accent-[var(--brand)]" /> A warning was sent</label>
                      <label className="flex items-center gap-2"><input type="radio" name="decision" value="none" className="accent-[var(--brand)]" /> No further action</label>
                    </fieldset>
                    <Textarea name="decisionNote" rows={3} maxLength={1000} placeholder="A note for the file (optional)" aria-label="Decision note" />
                    <div><SubmitButton variant="secondary" icon={<CheckCircle2 className="size-4" />}>Close the report</SubmitButton></div>
                  </form>
                </>
              ) : (
                <>
                  <p><Badge tone={r.decision === 'suspension' ? 'red' : 'green'}>{REPORT_DECISIONS[r.decision ?? ''] ?? 'Closed'}</Badge></p>
                  <p className="text-sm text-slate-600">{decider ? `${decider.name}, ` : ''}{r.decidedAt ? formatStamp(r.decidedAt, o.league.timezone) : ''}</p>
                  {r.decisionNote && <p className="whitespace-pre-wrap text-sm text-slate-800">{r.decisionNote}</p>}
                  {r.suspensionId && <Link href={`${b}/suspensions/${r.suspensionId}`} className="text-sm font-medium text-brand hover:underline">See the suspension</Link>}
                  <form action={reopenReport.bind(null, o.league.slug, r.id)}>
                    <SubmitButton variant="secondary" size="sm" icon={<RotateCcw className="size-4" />}>Reopen</SubmitButton>
                  </form>
                </>
              )}
              <form action={deleteReport.bind(null, o.league.slug, r.id)} className="border-t border-slate-100 pt-4">
                <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" />} confirm="Delete this report? The change history keeps a record of it.">Delete the report</SubmitButton>
              </form>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
