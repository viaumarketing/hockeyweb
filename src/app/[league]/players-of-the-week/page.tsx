// Players of the week and of the month: the forward, defenceman, rookie and goalie the league named
// for each week (Monday to Sunday) or month of a season, newest first (?period=month, ?season=).
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Star } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { FilterForm } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page, SectionTitle } from '@/components/site/Section';
import { StarCard } from '@/components/site/StarCards';
import { Avatar } from '@/components/ui/Avatar';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { TabLinks } from '@/components/ui/Tabs';
import { starPeriodName } from '@/lib/i18n/format';
import { starLineText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { PERIOD_TITLE, PERIODS, SLOT_LABEL, starShort, type StarPeriod } from '@/lib/people/star-rules';
import { approvedStars, starsOn } from '@/lib/people/stars';
import { one, siteOr404 } from '@/lib/site/params';
import { Download } from 'lucide-react';
import { starsPictureUrl } from '@/lib/social/pictures';

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/players-of-the-week'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const month = one((await searchParams).period) === 'month';
  // a shared link shows the latest players named, as their picture (src/app/api/og/stars)
  const shareSeason = await pickSeason(site.league.id, (await searchParams).season);
  const [shareLatest] = shareSeason ? await approvedStars(site.league, month ? 'month' : 'week', shareSeason.id) : [];
  const t = await siteT(site.league);
  const shareTitle = month ? t('Players of the month') : t('Players of the week');
  const shareName = shareLatest ? starPeriodName(t.locale, shareLatest.period, shareLatest.start, shareLatest.end) : '';
  return {
    title: shareTitle,
    description: month
      ? t('The {league}’s players of the month: the top forward, defenceman, rookie and goalie.', { league: site.league.name })
      : t('The {league}’s players of the week: the top forward, defenceman, rookie and goalie.', { league: site.league.name }),
    ...(shareLatest ? {
      openGraph: {
        siteName: site.league.name, title: `${shareTitle}, ${shareName}`,
        images: [{ url: starsPictureUrl(site.league.slug, month ? 'month' : 'week', shareLatest.start, { wide: true }), width: 1200, height: 630, alt: `${shareTitle}, ${shareName}` }],
      },
      twitter: { card: 'summary_large_image' as const, title: `${shareTitle}, ${shareName}` },
    } : {}),
  };
}

export default async function PlayersOfTheWeekPage({ params, searchParams }: PageProps<'/[league]/players-of-the-week'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const t = await siteT(league);
  const on = PERIODS.filter(p => starsOn(league, p));
  if (!on.length) notFound();
  const period: StarPeriod = one(sp.period) === 'month' && on.includes('month') ? 'month' : on[0];
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const list = season ? await approvedStars(league, period, season.id) : [];
  const [latest, ...earlier] = list;
  const base = href(site, '/players-of-the-week');
  const tabHref = (p: StarPeriod) => {
    const q = new URLSearchParams();
    if (p === 'month') q.set('period', 'month');
    if (season && !season.isCurrent) q.set('season', String(season.id));
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <Page>
      <PageHeader
        title={t(PERIOD_TITLE[period])}
        subtitle={season?.name}
        actions={season && seasons.length > 1 ? (
          <FilterForm action={base} keep={{ period: period === 'month' ? 'month' : null }}><SeasonSelect seasons={seasons} value={season.id} /></FilterForm>
        ) : undefined}
      />
      {on.length > 1 && <TabLinks className="mb-6" items={on.map(p => ({ href: tabHref(p), label: t(PERIOD_TITLE[p]), active: p === period }))} />}
      {!latest ? (
        <Empty icon={<Star />} title={period === 'month' ? t('No players of the month yet') : t('No players of the week yet')}>
          {season?.isCurrent === false
            ? (period === 'month' ? t('The league named no players of the month in {season}.', { season: season.name }) : t('The league named no players of the week in {season}.', { season: season.name }))
            : (period === 'month' ? t('The league’s players of the month show here once they’re named.') : t('The league’s players of the week show here once they’re named.'))}
        </Empty>
      ) : (
        <>
          <section aria-labelledby="latest-title">
            <SectionTitle id="latest-title" title={starPeriodName(t.locale, latest.period, latest.start, latest.end)} />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {latest.picks.map(p => <StarCard key={p.slot} site={site} pick={p} period={period} />)}
            </div>
            {/* their picture, to share (src/app/api/og/stars) */}
            <p className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm">
              <a href={starsPictureUrl(league.slug, period, latest.start, { download: true })} className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline">
                <Download className="size-4" aria-hidden /> {t('Download the picture')}
              </a>
              <a href={starsPictureUrl(league.slug, period, latest.start, { wide: true, download: true })} className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline">
                <Download className="size-4" aria-hidden /> {t('Download the wide picture')}
              </a>
            </p>
          </section>
          {earlier.length > 0 && (
            <section aria-labelledby="earlier-title" className="mt-12">
              <SectionTitle id="earlier-title" title={season?.isCurrent ? t('Earlier this season') : season ? t('Earlier in {season}', { season: season.name }) : t('Earlier in the season')} />
              <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-white">
                {earlier.map(w => (
                  <li key={w.start} className="grid gap-3 px-4 py-4 sm:px-5 lg:grid-cols-[11rem_1fr] lg:items-center">
                    <h3 className="font-display text-lg leading-none font-extrabold text-slate-900 uppercase">{starPeriodName(t.locale, w.period, w.start, w.end)}</h3>
                    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                      {w.picks.map(p => {
                        const key = starLineText(t, starShort(p.line));
                        return (
                          <li key={p.slot} className="flex min-w-0 items-center gap-2.5">
                            <Avatar name={p.name} photoKey={p.photoKey} size={36} />
                            <div className="min-w-0 text-sm">
                              <p className="text-xs font-semibold text-slate-500">{t(`${SLOT_LABEL[p.slot]}|star`)}</p>
                              <Link href={href(site, `/players/${p.playerId}`)} className="block truncate font-semibold text-slate-900 hover:text-brand hover:underline">{p.name}</Link>
                              <p className="flex items-center gap-1 truncate text-xs text-slate-500">{p.team && <TeamLogo team={p.team} size={12} />}{key}</p>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Page>
  );
}
