import type { Metadata } from 'next';
import Link from 'next/link';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { FilePlus2, FileText } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { db } from '@/db';
import { games, incidentReports } from '@/db/schema';
import { formatDay, relativeTime } from '@/lib/dates';
import { adminOffice } from '@/lib/people/context';
import { leagueTeams, teamAbbr } from '@/lib/people/discipline';
import { REPORT_DECISIONS } from '@/lib/people/suspensions';
import { disciplineTabs } from '../tabs';

export const metadata: Metadata = { title: 'Incident reports' };

export default async function ReportsPage({ params }: PageProps<'/office/[league]/discipline/reports'>) {
  const o = await adminOffice((await params).league);
  const [rows, teamMap] = await Promise.all([
    db.select().from(incidentReports).where(eq(incidentReports.leagueId, o.league.id)).orderBy(desc(incidentReports.createdAt)).limit(200),
    leagueTeams(o.league.id),
  ]);
  const gameRows = rows.length ? await db.select({ id: games.id, date: games.date, home: games.homeTeamId, away: games.awayTeamId }).from(games)
    .where(and(eq(games.leagueId, o.league.id), inArray(games.id, [...new Set(rows.map(r => r.gameId))]))) : [];
  const gm = new Map(gameRows.map(g => [g.id, g]));
  const abbr = (id: number) => teamAbbr(teamMap.get(id));
  const open = rows.filter(r => r.status === 'open');
  const closed = rows.filter(r => r.status !== 'open');
  const item = (r: (typeof rows)[number]) => {
    const g = gm.get(r.gameId);
    return (
      <li key={r.id}>
        <Link href={`${o.base}/discipline/reports/${r.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5">
          <FileText className="size-5 shrink-0 text-slate-400" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-slate-900">{r.personName || (r.teamId ? abbr(r.teamId) : 'The game')} <span className="font-normal text-slate-500">· {r.kind}</span></p>
            <p className="truncate text-sm text-slate-600">{g ? `${abbr(g.away)} at ${abbr(g.home)}, ${formatDay(g.date)}` : 'A game'} · by {r.reporter} · filed {relativeTime(r.createdAt)}</p>
          </div>
          {r.status === 'open' ? <Badge tone="amber">Open</Badge> : <Badge tone={r.decision === 'suspension' ? 'red' : 'green'}>{REPORT_DECISIONS[r.decision ?? ''] ?? 'Closed'}</Badge>}
        </Link>
      </li>
    );
  };
  return (
    <>
      <PageHeader title="Discipline" subtitle="Reports officials and staff send after a game: what happened, and what the league decided."
        actions={<ButtonLink href={`${o.base}/discipline/reports/new`} icon={<FilePlus2 className="size-4" />}>File a report</ButtonLink>} />
      <SectionTabs tabs={disciplineTabs(o.base, { reports: open.length })} active="reports" />
      {rows.length === 0 ? (
        <Card>
          <Empty className="py-14" icon={<FileText />} title="No reports yet" action={<ButtonLink href={`${o.base}/discipline/reports/new`} icon={<FilePlus2 className="size-4" />}>File the first report</ButtonLink>}>
            When a referee sends a report about a game (a match penalty, abuse of officials, an injury), file it here and decide on it.
          </Empty>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-6">
          <Card>
            <h2 className="border-b border-slate-100 px-5 py-3 font-display text-sm font-bold uppercase tracking-wide text-slate-900">Waiting for a decision · {open.length}</h2>
            {open.length ? <ul className="divide-y divide-slate-100">{open.map(item)}</ul> : <p className="px-5 py-4 text-sm text-slate-600">Every report has a decision.</p>}
          </Card>
          {closed.length > 0 && (
            <Card>
              <h2 className="border-b border-slate-100 px-5 py-3 font-display text-sm font-bold uppercase tracking-wide text-slate-900">Decided · {closed.length}</h2>
              <ul className="divide-y divide-slate-100">{closed.map(item)}</ul>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
