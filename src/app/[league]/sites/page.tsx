// Team websites: every team of the league with its own website on the platform (at the team's own
// domain, or its address on the platform), with its logo, name and address.
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ExternalLink, Globe } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';
import { leagueBase, teamSiteUrls } from '@/lib/site/teamsite';

export async function generateMetadata({ params }: PageProps<'/[league]/sites'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Team websites'), description: t('The websites of the {league}’s teams.', { league: site.league.name }) };
}

/** 'https://www.stallions.ca' → 'www.stallions.ca' */
const shown = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

export default async function TeamSitesPage({ params }: PageProps<'/[league]/sites'>) {
  const site = await siteOr404((await params).league);
  // on a team's website: the league's list
  if (site.teamId) redirect(href(await leagueBase(site), '/sites'));
  const { league } = site;
  const tr = await siteT(league);
  const [tm, urls] = await Promise.all([leagueTeams(league.id), teamSiteUrls(league)]);
  const list = [...tm.values()].filter(t => t.active && urls.has(t.id));
  return (
    <Page>
      <PageHeader title={tr('Team websites')} subtitle={tr('Schedule, roster, news and tickets from each team of the {league}.', { league: league.shortName || league.name })} />
      {list.length === 0 ? (
        <Empty icon={<Globe />} title={tr('No team websites yet')}>{tr('Each team’s website shows here once the league adds its teams.')}</Empty>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map(t => {
            const a = urls.get(t.id)!;
            return (
              <li key={t.id}>
                <a href={a.url} className="card group flex h-full items-center gap-4 p-4 transition-shadow hover:shadow-lift focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
                  <span className="flex size-16 shrink-0 items-center justify-center rounded-full bg-white ring-1 ring-line">
                    <TeamLogo team={t} size={48} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm text-slate-500">{t.city}</span>
                    <span className="block font-display text-xl leading-tight font-extrabold text-slate-900 uppercase group-hover:text-brand">{t.name}</span>
                    <span className="mt-1 flex items-center gap-1 text-sm font-medium text-brand">
                      <span className="truncate">{shown(a.url)}</span>
                      <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                    </span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
