// Fans & alerts: how many people follow the league and its teams, the league's alert settings
// (fans' alerts on or off, the game-day email's hour, the daily report), a test alert, and the
// alerts that went out lately.
import type { Metadata } from 'next';
import { BellRing, FileText, Send } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm } from '@/components/people/form';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { fanAlertSettings, GAMEDAY_HOURS, hourLabel, REPORT_HOURS, reportSettings } from '@/lib/accounts/alert-settings';
import { formatStamp } from '@/lib/dates';
import { officeAdmin } from '@/lib/office/context';
import { ALERT_KINDS, fanNumbers, recentAlerts } from '@/lib/office/fans';
import { leagueTeams } from '@/lib/people/discipline';
import { saveFanSettings, sendTestAlert } from './actions';

export const metadata: Metadata = { title: 'Fans & alerts' };

export default async function FansPage({ params }: PageProps<'/office/[league]/fans'>) {
  const o = await officeAdmin((await params).league);
  const [n, log, tm] = await Promise.all([fanNumbers(o.league.id), recentAlerts(o.league.id), leagueTeams(o.league.id)]);
  const alerts = fanAlertSettings(o.league.settings);
  const report = reportSettings(o.league.settings);
  const teams = [...tm.values()].filter(t => t.active || n.byTeam.has(t.id))
    .map(t => ({ ...t, fans: n.byTeam.get(t.id) ?? 0 })).sort((a, b) => b.fans - a.fans || a.name.localeCompare(b.name));
  const most = Math.max(1, ...teams.map(t => t.fans));
  return (
    <>
      <PageHeader title="Fans & alerts" subtitle="Who follows the league, the alerts they get, and the daily report for your team managers."
        actions={<ButtonLink href={`${o.base}/fans/report`} variant="secondary" size="sm" icon={<FileText className="size-4" />}>Daily report</ButtonLink>} />
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat label="Followers" value={n.followers} hint={`${n.verified} with a confirmed email`} />
          <Stat label="New this week" value={n.newThisWeek} />
          <Stat label="Phone alerts on" value={n.withDevices} hint="followers with a device" />
          <Stat label="Alert emails on" value={n.withEmails} hint="followers" />
          <Stat label="Alerts this week" value={n.alertsThisWeek} hint="emails and phone alerts" />
        </div>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Followers by team" subtitle="People who follow each team: they get its alerts if they turned them on." />
            {teams.length ? (
              <ul className="divide-y divide-slate-100">
                {teams.map(t => (
                  <li key={t.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <span className="w-40 min-w-0 shrink-0 truncate font-medium text-slate-800">{[t.city, t.name].filter(Boolean).join(' ')}</span>
                    <span className="h-2 flex-1 rounded-full bg-slate-100" aria-hidden>
                      <span className="block h-2 rounded-full bg-brand" style={{ width: `${Math.round((t.fans / most) * 100)}%` }} />
                    </span>
                    <span className="w-10 text-right font-semibold tabular-nums text-slate-900">{t.fans}</span>
                  </li>
                ))}
              </ul>
            ) : <CardBody><p className="text-sm text-slate-500">No teams yet.</p></CardBody>}
          </Card>

          <div className="space-y-6">
            <Card>
              <CardHeader title="Alert settings" />
              <CardBody>
                <StateForm action={saveFanSettings.bind(null, o.league.slug)} className="space-y-5">
                  <CheckField name="alertsOn" checked={alerts.on} label="Send fans alerts about the league’s games"
                    hint="Game-day and final-score emails, and phone alerts for goals, to the fans who turned them on." />
                  <SelectField name="gamedayHour" label="Game-day emails go out at" value={alerts.gamedayHour}
                    hint="In each fan’s own time zone, on days their teams play."
                    options={GAMEDAY_HOURS.map(h => ({ value: h, label: hourLabel(h) }))} />
                  <CheckField name="reportOn" checked={report.on} label="Send team managers the daily report"
                    hint="A morning email with the last day’s trades, waivers and suspensions, on days with news." />
                  <SelectField name="reportHour" label="The daily report goes out at" value={report.hour} hint="League time."
                    options={REPORT_HOURS.map(h => ({ value: h, label: hourLabel(h) }))} />
                  <CheckField name="reportAdmins" checked={report.admins} label="League admins can get it too"
                    hint="Each admin turns it on in their account, under Following & alerts." />
                  <FormFooter className="border-0 pt-0">
                    <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
                  </FormFooter>
                </StateForm>
              </CardBody>
            </Card>

            <Card>
              <CardHeader title="Test alert" action={<BellRing className="size-5 text-slate-400" aria-hidden />} />
              <CardBody className="space-y-3">
                <p className="text-sm text-slate-600">Sends an alert to your own phone or computer, to see what fans see. Turn alerts on for your device in your account first.</p>
                <form action={sendTestAlert.bind(null, o.league.slug)}>
                  <SubmitButton variant="secondary" size="sm" pendingText="Sending…" icon={<Send className="size-4" />}>Send me a test alert</SubmitButton>
                </form>
              </CardBody>
            </Card>
          </div>
        </div>

        <Card>
          <CardHeader title="Recent alerts" subtitle="The last 30 days: emails to fans and staff, and phone alerts." />
          {log.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-2 font-semibold">When</th>
                    <th className="px-3 py-2 font-semibold">What</th>
                    <th className="px-3 py-2 font-semibold">Alert</th>
                    <th className="px-3 py-2 text-right font-semibold">Emails</th>
                    <th className="px-5 py-2 text-right font-semibold">Devices reached</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {log.map((a, i) => (
                    <tr key={i}>
                      <td className="whitespace-nowrap px-5 py-2 text-slate-500">{formatStamp(a.at, o.league.timezone)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-slate-700">{ALERT_KINDS[a.kind] ?? a.kind}</td>
                      <td className="px-3 py-2 text-slate-900">{a.title ?? ''}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{a.emails || ''}</td>
                      <td className="px-5 py-2 text-right tabular-nums">{a.devices ? `${a.delivered} of ${a.devices}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <CardBody><Empty icon={<BellRing />} title="No alerts yet">Alerts show here once fans follow the teams and turn them on.</Empty></CardBody>
          )}
        </Card>
      </div>
    </>
  );
}
