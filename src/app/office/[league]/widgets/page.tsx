// Widgets & API: the league's live widgets for other websites (built, previewed and copied here),
// every team's website address, and the calendars, feeds and data the league publishes.
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Braces, CalendarPlus, ExternalLink, FileSpreadsheet, Rss } from 'lucide-react';
import { WidgetBuilder } from '@/components/office/WidgetBuilder';
import { CopyButton } from '@/components/people/CopyButton';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { env } from '@/lib/env';
import { leagueTeams, standingsFor } from '@/lib/hockey/queries';
import { getCurrentSeason, leagueAbsoluteUrl } from '@/lib/leagues';
import { officeAdmin } from '@/lib/office/context';
import { teamSiteUrls } from '@/lib/site/teamsite';

export const metadata: Metadata = { title: 'Widgets & API' };

function LinkRow({ icon, label, about, href }: { icon: ReactNode; label: string; about: string; href: string }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
      <span className="flex min-w-0 flex-1 items-start gap-3">
        <span className="mt-0.5 shrink-0 text-slate-400 [&>svg]:size-4">{icon}</span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-slate-900">{label}</span>
          <span className="block text-xs text-slate-500">{about}</span>
          <a href={href} target="_blank" rel="noopener noreferrer" className="mt-0.5 block truncate font-mono text-xs text-brand hover:underline">{href}</a>
        </span>
      </span>
      <CopyButton text={href} label="Copy" />
    </li>
  );
}

export default async function WidgetsPage({ params }: PageProps<'/office/[league]/widgets'>) {
  const o = await officeAdmin((await params).league);
  const { league } = o;
  const season = await getCurrentSeason(league.id);
  const [tm, urls, site, sd] = await Promise.all([
    leagueTeams(league.id),
    teamSiteUrls(league),
    leagueAbsoluteUrl(league),
    season ? standingsFor(league, season.id) : null,
  ]);
  const teams = [...tm.values()].filter(t => t.active).sort((a, b) => `${a.city} ${a.name}`.localeCompare(`${b.city} ${b.name}`));
  const divisions = (sd?.byDivision ?? []).filter(d => Number(d.key) > 0).map(d => ({ id: Number(d.key), name: d.name }));
  const app = env.appUrl.replace(/\/+$/, '');
  const api = `${app}/api/v2/leagues/${league.slug}`;
  const webcal = `${api}/calendar.ics`.replace(/^https?:\/\//, 'webcal://');
  const first = teams[0];

  return (
    <>
      <PageHeader title="Widgets & API" subtitle="Put the league’s scores, standings and news on other websites, and connect calendars and apps to its data." />
      <div className="space-y-6">
        <Card>
          <CardHeader title="Widgets" subtitle="Live, in the league’s colours, and they fit any website: choose one, then copy the code into your page." />
          <CardBody>
            <WidgetBuilder
              origin={app}
              league={league.slug}
              leagueName={league.name}
              teams={teams.map(t => ({ slug: t.slug, name: `${t.city} ${t.name}` }))}
              divisions={divisions}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Team websites"
            subtitle="Every team has a website of its own, with its colours, schedule, roster, news, tickets and sponsors. Nothing to set up."
          />
          {teams.length === 0 ? (
            <CardBody><p className="text-sm text-slate-500">The teams’ websites appear here once the league has teams.</p></CardBody>
          ) : (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {teams.map(t => {
                const u = urls.get(t.id);
                if (!u) return null;
                const also = [u.domain && u.url !== u.domain ? u.domain : null, u.subdomain && u.url !== u.subdomain ? u.subdomain : null, u.url !== u.path ? u.path : null].filter((x): x is string => !!x);
                return (
                  <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      <TeamLogo team={t} size={28} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{t.city} {t.name}</span>
                        <a href={u.url} target="_blank" rel="noopener noreferrer" className="block truncate font-mono text-xs text-brand hover:underline">{u.url}</a>
                        {also.length > 0 && <span className="block truncate text-xs text-slate-500">Also at {also.join(' and ')}</span>}
                      </span>
                    </span>
                    <CopyButton text={u.url} label="Copy" />
                    <a href={u.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                      <ExternalLink className="size-3.5" aria-hidden /> Open
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
          <CardBody className="space-y-1.5 border-t border-slate-100 text-sm text-slate-600">
            <p>
              A team’s website is always at <span className="font-mono text-xs">{app.replace(/^https?:\/\//, '')}/{league.slug}/sites/&lt;team&gt;</span>
              {env.baseDomain ? <> and at <span className="font-mono text-xs">&lt;team&gt;--{league.slug}.{env.baseDomain}</span></> : null}.
            </p>
            <p>
              To show it at a domain of its own, like <span className="font-mono text-xs">www.teamname.com</span>, add the domain in{' '}
              <Link href={`${o.base}/settings/domains`} className="link">Domains</Link> and pick the team. Team managers keep their team’s sponsors on the team’s page in the office.
            </p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Calendars and feeds" subtitle="For calendar apps, news readers and spreadsheets. They stay up to date." />
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            <LinkRow icon={<CalendarPlus />} label="Schedule calendar" about="Subscribe in Google, Apple or Outlook calendars. Add ?team= a team’s short name for one team’s games." href={webcal} />
            {first && <LinkRow icon={<CalendarPlus />} label={`${first.city} ${first.name} calendar`} about="One team’s games: every team has its own." href={`${webcal}?team=${first.slug}`} />}
            <LinkRow icon={<Rss />} label="News feed (RSS)" about="The league’s stories and recaps, for news readers. Add ?team= for one team’s." href={`${api}/news.rss`} />
            <LinkRow icon={<FileSpreadsheet />} label="Schedule and results (CSV)" about="Opens in Excel, Numbers or Google Sheets." href={`${api}/schedule?format=csv`} />
            <LinkRow icon={<FileSpreadsheet />} label="Skater stats (CSV)" about="This season’s skater stats." href={`${api}/stats/skaters?format=csv`} />
            <LinkRow icon={<FileSpreadsheet />} label="Goalie stats (CSV)" about="This season’s goalie stats." href={`${api}/stats/goalies?format=csv`} />
            <LinkRow icon={<FileSpreadsheet />} label="Team stats (CSV)" about="This season’s team stats." href={`${api}/stats/teams?format=csv`} />
          </ul>
        </Card>

        <Card>
          <CardHeader
            title="Data API"
            subtitle="Read-only JSON for apps and other websites, with no key needed. Live games are always current."
            action={<a href={`${app}/api/v2`} target="_blank" rel="noopener noreferrer" className="link text-sm">Full reference</a>}
          />
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            <LinkRow icon={<Braces />} label="League" about="Its seasons, teams, points and links to everything below." href={api} />
            <LinkRow icon={<Braces />} label="Scoreboard" about="Today’s games with scorers, shots and stars. Add ?date=YYYY-MM-DD for another day." href={`${api}/scoreboard`} />
            <LinkRow icon={<Braces />} label="Schedule" about="The season’s games. Add ?team= for one team’s." href={`${api}/schedule`} />
            <LinkRow icon={<Braces />} label="Standings" about="With clinch marks, records, the last ten and streaks." href={`${api}/standings`} />
            <LinkRow icon={<Braces />} label="Stats" about="Skaters, goalies (and teams) with their columns." href={`${api}/stats/skaters`} />
            <LinkRow icon={<Braces />} label="Teams" about="The season’s teams with divisions and records." href={`${api}/teams`} />
            <LinkRow icon={<Braces />} label="News" about="Published stories and recaps, newest first." href={`${api}/news`} />
          </ul>
          <CardBody className="border-t border-slate-100 text-sm text-slate-600">
            The league’s website: <a href={site} target="_blank" rel="noopener noreferrer" className="link">{site.replace(/^https?:\/\//, '')}</a>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
