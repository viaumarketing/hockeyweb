// The league's news: stories and game recaps, newest first, for a team (?team=) or by kind
// (?kind=story|recap), in pages.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, Newspaper } from 'lucide-react';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { NewsFeature, NewsTile } from '@/components/site/NewsCard';
import { Page } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { TeamSiteNews } from '@/components/site/teamsite/TeamSitePages';
import { cx } from '@/lib/cx';
import { leagueTeams } from '@/lib/hockey/queries';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { hasRecaps, newsList } from '@/lib/site/news';
import { intParam, one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { siteCanonical } from '@/lib/site/teamsite';

const PER_PAGE = 12;

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/news'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const kind = one((await searchParams).kind);
  const t = await siteT(site.league);
  return {
    title: kind === 'recap' ? t('Game recaps') : t('News'),
    description: t('The latest from the {league}: stories, announcements and game recaps.', { league: site.league.name }),
    // alternates replaces the team site's: its canonical address goes with the feed
    alternates: {
      ...(site.teamId ? { canonical: await siteCanonical(site, '/news') } : {}),
      types: { 'application/rss+xml': `/api/v2/leagues/${site.league.slug}/news.rss` },
    },
  };
}

export default async function NewsPage({ params, searchParams }: PageProps<'/[league]/news'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  if (site.teamId) return <TeamSiteNews site={site} sp={sp} />;
  const { league } = site;
  const t = await siteT(league);
  const kindParam = one(sp.kind);
  const kind = kindParam === 'recap' || kindParam === 'story' ? kindParam : null;
  const [team, recaps, teams] = await Promise.all([findTeam(league.id, one(sp.team)), hasRecaps(league.id), leagueTeams(league.id)]);
  const page = intParam(sp.page, 1, 1, 1000);
  const items = await newsList(league.id, { teamId: team?.id, kind, limit: PER_PAGE + 1, offset: (page - 1) * PER_PAGE });
  const more = items.length > PER_PAGE;
  const list = items.slice(0, PER_PAGE);
  const lead = page === 1 ? list.find(n => n.featured && n.kind !== 'recap') ?? list[0] : null;
  const rest = list.filter(n => n !== lead);
  const state = { team: team?.slug ?? null, kind };
  const link = (extra: Record<string, string | number | null>) => href(site, `/news${qs({ ...state, ...extra })}`);
  const story = (slug: string) => href(site, `/news/${slug}`);

  return (
    <Page>
      <PageHeader
        title={kind === 'recap' ? t('Game recaps') : t('News')}
        subtitle={team ? `${team.city} ${team.name}` : undefined}
        actions={(
          <FilterForm action={href(site, '/news')} keep={{ kind }}>
            <AutoSelect key={`t${team?.id ?? ''}`} label={t('Team')} name="team" defaultValue={team?.slug ?? ''}>
              <option value="">{t('All teams')}</option>
              {[...teams.values()].filter(x => x.active).sort((a, b) => a.city.localeCompare(b.city)).map(x => <option key={x.id} value={x.slug}>{x.city} {x.name}</option>)}
            </AutoSelect>
          </FilterForm>
        )}
      />
      {recaps && (
        <PillLinks
          className="mb-6"
          items={[
            { href: link({ kind: null }), label: t('All|news'), active: !kind },
            { href: link({ kind: 'story' }), label: t('Stories'), active: kind === 'story' },
            { href: link({ kind: 'recap' }), label: t('Game recaps'), active: kind === 'recap' },
          ]}
        />
      )}
      {list.length === 0 ? (
        <Empty icon={<Newspaper />} title={page > 1 ? t('No more stories') : t('No news yet')}>
          {page > 1 ? <Link className="link" href={link({ page: null })}>{t('Back to the latest news')}</Link> : t('Stories and game recaps appear here as the league posts them.')}
        </Empty>
      ) : (
        <div className="space-y-6">
          {lead && <NewsFeature item={lead} href={story(lead.slug)} />}
          {rest.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {rest.map(n => <NewsTile key={n.id} item={n} href={story(n.slug)} />)}
            </div>
          )}
        </div>
      )}
      {(page > 1 || more) && (
        <nav aria-label={t('Pages')} className="mt-6 flex items-center justify-between text-sm">
          <Link href={link({ page: page > 2 ? page - 1 : null })} aria-disabled={page <= 1} className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', page <= 1 && 'pointer-events-none opacity-40')}>
            <ChevronLeft className="size-4" aria-hidden /> {t('Newer')}
          </Link>
          <span className="text-slate-500">{t('Page {n}', { n: page })}</span>
          <Link href={link({ page: page + 1 })} aria-disabled={!more} className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', !more && 'pointer-events-none opacity-40')}>
            {t('Older')} <ChevronRight className="size-4" aria-hidden />
          </Link>
        </nav>
      )}
    </Page>
  );
}
