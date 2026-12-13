// The daily report as each team's managers (or the league's admins) would get it this morning,
// and a copy by email for the admin looking at it.
import type { Metadata } from 'next';
import { Send } from 'lucide-react';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { hourLabel, reportSettings } from '@/lib/accounts/alert-settings';
import { officeAdmin, toId } from '@/lib/office/context';
import { reportPreview } from '@/lib/people/daily-report';
import { leagueTeams } from '@/lib/people/discipline';
import { sendReportCopy } from '../actions';

export const metadata: Metadata = { title: 'Daily report' };

export default async function ReportPreviewPage({ params, searchParams }: PageProps<'/office/[league]/fans/report'>) {
  const o = await officeAdmin((await params).league);
  const sp = await searchParams;
  const tm = await leagueTeams(o.league.id);
  const asked = toId(sp.team);
  const team = asked && tm.has(asked) ? asked : null;
  const preview = await reportPreview(o.league.id, team ? { admin: false, teamIds: [team] } : { admin: true, teamIds: [] });
  const s = reportSettings(o.league.settings);
  const base = `${o.base}/fans/report`;
  const tabs = [
    { href: base, label: 'League admins', active: !team },
    ...[...tm.values()].filter(t => t.active).map(t => ({ href: `${base}?team=${t.id}`, label: t.name, active: t.id === team })),
  ];
  return (
    <>
      <PageHeader title="Daily report" crumbs={[{ href: `${o.base}/fans`, label: 'Fans & alerts' }]}
        subtitle={s.on ? `Team managers get it at ${hourLabel(s.hour)} (league time), on days with news.` : 'The daily report is off: turn it on under Fans & alerts.'} />
      <div className="space-y-4">
        <PillLinks items={tabs} />
        {preview?.report.empty && <Notice>Nothing happened in the last day, so no report would go out today.</Notice>}
        <Card>
          <CardHeader title={preview?.report.subject ?? 'Daily report'} subtitle={team ? `As the ${tm.get(team)?.name ?? 'team'}’s managers would get it now.` : 'As the league’s admins would get it now.'}
            action={
              <form action={sendReportCopy.bind(null, o.league.slug)}>
                {team && <input type="hidden" name="team" value={team} />}
                <SubmitButton variant="secondary" size="sm" pendingText="Sending…" icon={<Send className="size-4" />}>Send me a copy</SubmitButton>
              </form>
            } />
          <CardBody>
            {preview ? (
              <iframe srcDoc={preview.html} sandbox="" title="The daily report" className="h-[640px] w-full rounded-xl border border-slate-200 bg-white" />
            ) : <p className="text-sm text-slate-500">The report couldn’t be made.</p>}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
