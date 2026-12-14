// The season archive: every season with its champion, who finished first and how many games were
// played, linking to that season's standings, schedule, stats, playoffs and awards.
import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarRange, Trophy } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Page } from '@/components/site/Section';
import { Badge } from '@/components/ui/Badge';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';
import { seasonArchive } from '@/lib/site/seasons';

export async function generateMetadata({ params }: PageProps<'/[league]/seasons'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Season archive'), description: t('Champions, standings, schedules and statistics from every season of the {league}.', { league: site.league.name }) };
}

export default async function SeasonsPage({ params }: PageProps<'/[league]/seasons'>) {
  const site = await siteOr404((await params).league);
  const list = await seasonArchive(site.league);
  const t = await siteT(site.league);
  return (
    <Page>
      <PageHeader eyebrow={site.league.shortName || site.league.name} title={t('Season archive')} subtitle={t('Champions, standings, schedules and statistics from every season.')} />
      {list.length === 0 ? <Empty icon={<CalendarRange />} title={t('No seasons yet')} /> : (
        <div className="grid gap-4 md:grid-cols-2">
          {list.map(({ season, champion, leader, played, scheduled, hasPlayoffs }) => {
            const q = season.isCurrent ? '' : `?season=${season.id}`;
            const link = (path: string, label: string) => <Link href={href(site, `${path}${q}`)} className="font-medium text-brand hover:underline">{label}</Link>;
            return (
              <section key={season.id} className="card p-5" aria-labelledby={`season-${season.id}`}>
                <div className="flex items-center justify-between gap-3">
                  <h2 id={`season-${season.id}`} className="font-display text-2xl font-bold uppercase tracking-wide text-slate-900">{season.name}</h2>
                  {season.isCurrent && <Badge tone="brand">{t('Current season')}</Badge>}
                </div>
                <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
                  <div>
                    <dt className="text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{t('Champion')}</dt>
                    <dd className="mt-1 font-semibold text-slate-900">
                      {champion ? <Link href={href(site, `/teams/${champion.slug}`)} className="flex items-center gap-1.5 hover:underline"><Trophy className="size-4 shrink-0 text-accent" aria-hidden /><TeamLogo team={champion} size={20} />{champion.abbr || champion.name}</Link>
                        : <span className="font-normal text-slate-400">{season.isCurrent ? t('To be decided') : '—'}</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{season.isCurrent ? t('First place') : t('Regular season')}</dt>
                    <dd className="mt-1 font-semibold text-slate-900">
                      {leader ? <Link href={href(site, `/teams/${leader.team.slug}`)} className="flex items-center gap-1.5 hover:underline"><TeamLogo team={leader.team} size={20} />{leader.team.abbr || leader.team.name}<span className="font-normal text-slate-500">{t('{n} pts', { n: leader.pts })}</span></Link>
                        : <span className="font-normal text-slate-400">—</span>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-500">{t('Games played')}</dt>
                    <dd className="mt-1 font-semibold text-slate-900">{played}{season.isCurrent && scheduled > played ? <span className="font-normal text-slate-500"> {t('of {n}|games', { n: scheduled })}</span> : null}</dd>
                  </div>
                </dl>
                <p className="mt-4 flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-sm">
                  {link('/standings', t('Standings'))}
                  {link('/schedule', t('Schedule & results'))}
                  {link('/stats', t('Statistics'))}
                  {hasPlayoffs && link('/playoffs', t('Playoffs'))}
                  {link('/awards', t('Awards'))}
                </p>
              </section>
            );
          })}
        </div>
      )}
    </Page>
  );
}
