// The league site's footer: its partners on white, then the league's mark, contacts and every
// section of the site on its deep colour.
import Link from 'next/link';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { PlatformMark } from '@/components/layout/PlatformMark';
import { db } from '@/db';
import { sponsors } from '@/db/schema';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { translator } from '@/lib/i18n';
import { siteLocale } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';
import { starsOn } from '@/lib/people/star-rules';
import { siteMenu } from '@/lib/site/pages';
import { hasPublicPhotos } from '@/lib/site/photos';
import { mediaUrl } from '@/lib/storage-url';
import { LeagueMark } from './LeagueMark';

const SOCIAL_NAMES: Record<string, string> = { x: 'X', twitter: 'X', youtube: 'YouTube', tiktok: 'TikTok', linkedin: 'LinkedIn' };

export async function LeagueFooter({ site }: { site: Site }) {
  const { league } = site;
  const sp = await db.select().from(sponsors).where(and(eq(sponsors.leagueId, league.id), isNull(sponsors.teamId), eq(sponsors.active, true))).orderBy(asc(sponsors.sortOrder)).limit(24).catch(() => []);
  const social = Object.entries(league.social || {}).filter(([, v]) => !!v) as [string, string][];
  // photo albums, and the pages and links the league adds to its menu (Office → Pages & menu)
  const locale = await siteLocale(league);
  const t = translator(locale);
  const [hasPhotos, added] = await Promise.all([hasPublicPhotos(league.id, null), siteMenu(site, locale)]);
  const groups: { title: string; wide?: boolean; links: { label: string; to: string; external?: boolean }[] }[] = [
    {
      title: t('League'),
      links: [
        { label: t('Scores'), to: href(site, '/scores') },
        { label: t('Schedule'), to: href(site, '/schedule') },
        { label: t('Standings'), to: href(site, '/standings') },
        { label: t('Stats'), to: href(site, '/stats') },
        { label: t('Teams'), to: href(site, '/teams') },
        { label: t('News'), to: href(site, '/news') },
        ...(hasPhotos ? [{ label: t('Photos'), to: href(site, '/photos') }] : []),
        { label: t('Transactions'), to: href(site, '/transactions') },
      ],
    },
    {
      title: t('History'),
      links: [
        { label: t('Records'), to: href(site, '/records') },
        { label: t('Awards'), to: href(site, '/awards') },
        ...(starsOn(league, 'week') || starsOn(league, 'month') ? [{ label: starsOn(league, 'week') ? t('Players of the week') : t('Players of the month'), to: href(site, `/players-of-the-week${starsOn(league, 'week') ? '' : '?period=month'}`) }] : []),
        { label: t('Season archive'), to: href(site, '/seasons') },
        { label: t('Suspensions'), to: href(site, '/suspensions') },
        { label: t('Player lists'), to: href(site, '/lists') },
      ],
    },
    {
      title: t('Fans'),
      wide: true,
      links: [
        { label: t('Add the schedule to your calendar'), to: `/api/v2/leagues/${league.slug}/calendar.ics`, external: true },
        { label: t('Download the schedule (CSV)'), to: `/api/v2/leagues/${league.slug}/schedule?format=csv`, external: true },
        { label: t('Team websites'), to: href(site, '/sites') },
        { label: t('Player search'), to: href(site, '/search') },
        { label: t('About the {league}', { league: league.shortName || league.name }), to: href(site, '/about') },
        ...added.map(m => ({ label: m.label, to: m.href, external: m.external })),
      ],
    },
  ];
  return (
    <footer className="mt-16">
      {sp.length > 0 && (
        <section aria-labelledby="partners-title" className="border-t border-line bg-white">
          <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
            <h2 id="partners-title" className="text-center text-sm font-semibold text-slate-500">{t('Our partners')}</h2>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-x-12 gap-y-5">
              {sp.map(s => {
                const logo = mediaUrl(s.logoKey);
                const inner = logo
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={logo} alt={s.name} className="h-11 w-auto object-contain opacity-75 grayscale transition hover:opacity-100 hover:grayscale-0" loading="lazy" />
                  : <span className="font-display text-xl font-extrabold uppercase text-slate-400 transition-colors hover:text-slate-700">{s.name}</span>;
                return s.url ? <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer sponsored">{inner}</a> : <span key={s.id}>{inner}</span>;
              })}
            </div>
          </div>
        </section>
      )}
      <div className="h-[3px] bg-accent" aria-hidden />
      <div className="bg-brand-deep text-brand-contrast">
        <div className="mx-auto grid max-w-7xl gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <Link href={href(site, '/')} className="inline-flex items-center gap-4">
              <LeagueMark league={league} size={64} />
              <span className="font-display text-[1.75rem] leading-none font-extrabold uppercase">{league.shortName || league.name}</span>
            </Link>
            {league.tagline && <p className="mt-3 max-w-xs text-sm opacity-75">{league.tagline}</p>}
            <div className="mt-5 space-y-1 text-sm opacity-85">
              {league.contactEmail && <a href={`mailto:${league.contactEmail}`} className="block hover:underline">{league.contactEmail}</a>}
              {league.contactPhone && <a href={`tel:${league.contactPhone.replace(/[^\d+]/g, '')}`} className="block hover:underline">{league.contactPhone}</a>}
              {league.websiteUrl && <a href={league.websiteUrl} className="block hover:underline" rel="noopener">{league.websiteUrl.replace(/^https?:\/\//, '')}</a>}
              {league.mailingAddress && <address className="pt-1 whitespace-pre-line not-italic opacity-90">{league.mailingAddress}</address>}
            </div>
            {social.length > 0 && (
              <ul className="mt-5 flex flex-wrap gap-2" aria-label={t('Follow the league')}>
                {social.map(([k, v]) => (
                  <li key={k}>
                    <a href={v} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded border border-white/20 px-3 text-sm font-semibold capitalize hover:bg-white/10">
                      {SOCIAL_NAMES[k.toLowerCase()] ?? k}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <nav aria-label={t('Site')} className="grid grid-cols-2 gap-8 sm:grid-cols-3 lg:col-span-8">
            {groups.map(gr => (
              <div key={gr.title} className={gr.wide ? 'col-span-2 sm:col-span-1' : undefined}>
                <h2 className="font-display text-lg font-extrabold uppercase">{gr.title}</h2>
                <ul className="mt-3 space-y-2 text-sm">
                  {gr.links.map(l => (
                    <li key={l.label}>
                      {l.external
                        ? <a href={l.to} className="opacity-80 hover:underline hover:opacity-100">{l.label}</a>
                        : <Link href={l.to} className="opacity-80 hover:underline hover:opacity-100">{l.label}</Link>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="border-t border-white/10">
          <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-4 text-xs sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <p className="opacity-70">© {new Date().getFullYear()} {league.name}</p>
            <p className="opacity-80">
              {t('Powered by')}{' '}
              <a href={env.appUrl} className="inline-flex items-center gap-1.5 align-middle font-semibold hover:underline">
                <PlatformMark size={16} lazy />{await platformName()}
              </a>
            </p>
          </div>
        </div>
      </div>
    </footer>
  );
}
