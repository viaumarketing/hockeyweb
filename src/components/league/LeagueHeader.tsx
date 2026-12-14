// The league site's masthead: the league's mark and name on its colour, search, the account menu,
// and the sections below it, closed off by a line of the league's second colour.
import Link from 'next/link';
import { Search } from 'lucide-react';
import { AccountMenu } from '@/components/layout/AccountMenu';
import { officeLeaguesFor } from '@/lib/auth/office';
import { getViewer } from '@/lib/auth/viewer';
import { hasPublicDraft } from '@/lib/draft/read';
import { translator } from '@/lib/i18n';
import { offersSwitch, siteLocale } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';
import { hasOpenForm } from '@/lib/registration/forms';
import { hasOpenBallot } from '@/lib/site/ballots';
import { siteMenu } from '@/lib/site/pages';
import { hasPublicPhotos } from '@/lib/site/photos';
import { LanguageSwitch } from './LanguageSwitch';
import { LeagueMark } from './LeagueMark';
import { LeagueNav, MobileMenu, type NavItem } from './LeagueNav';

export async function LeagueHeader({ site, hasPlayoffs, hasVideo, hasMoves = false }: { site: Site; hasPlayoffs: boolean; hasVideo: boolean; hasMoves?: boolean }) {
  const { league } = site;
  // custom domains don't share the platform's sign-in cookie
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const office = await officeLeaguesFor(viewer);
  const hasDraft = await hasPublicDraft(league.id);
  const locale = await siteLocale(league);
  const t = translator(locale);
  // photo albums, then the pages and links the league adds to its menu (Office → Pages & menu)
  const [hasPhotos, added] = await Promise.all([hasPublicPhotos(league.id, null), siteMenu(site, locale)]);
  const nav: NavItem[] = [
    { href: href(site, '/'), label: t('Home'), exact: true },
    { href: href(site, '/scores'), label: t('Scores') },
    { href: href(site, '/standings'), label: t('Standings') },
    { href: href(site, '/stats'), label: t('Stats') },
    { href: href(site, '/teams'), label: t('Teams') },
    ...(hasPlayoffs ? [{ href: href(site, '/playoffs'), label: t('Playoffs') }] : []),
    { href: href(site, '/news'), label: t('News') },
    ...(hasMoves ? [{ href: href(site, '/transactions'), label: t('Transactions') }] : []),
    ...(hasDraft ? [{ href: href(site, '/draft'), label: t('Draft') }] : []),
    ...(hasVideo ? [{ href: href(site, '/watch'), label: t('Watch') }] : []),
    ...(hasPhotos ? [{ href: href(site, '/photos'), label: t('Photos') }] : []),
    // while a registration form takes sign-ups (src/lib/registration)
    ...((await hasOpenForm(league.id)) ? [{ href: href(site, '/register'), label: t('Register') }] : []),
    // while a fans' ballot is open (src/lib/site/ballots.ts)
    ...((await hasOpenBallot(league.id)) ? [{ href: href(site, '/vote'), label: t('Vote') }] : []),
    ...added.map(m => ({ href: m.href, label: m.label })),
  ];
  // the link to the other language, when the league offers both (Office → Settings → Branding)
  const both = offersSwitch(league.settings);
  return (
    <header className="relative z-30 bg-brand text-brand-contrast">
      <div className="mx-auto flex h-[4.5rem] max-w-7xl items-center gap-3 px-4 sm:h-20 sm:px-6">
        <Link href={href(site, '/')} className="flex min-w-0 items-center gap-3 sm:gap-4">
          <span className="hidden sm:block"><LeagueMark league={league} size={52} /></span>
          <span className="sm:hidden"><LeagueMark league={league} size={40} /></span>
          <span className="min-w-0">
            <span className="block truncate font-display text-[1.375rem] font-extrabold uppercase leading-none sm:text-[2rem]">{league.shortName || league.name}</span>
            {league.tagline && <span className="mt-1 hidden truncate text-[0.8125rem] opacity-75 sm:block">{league.tagline}</span>}
          </span>
        </Link>
        <div className="ml-auto flex items-center gap-1">
          <form action={href(site, '/search')} method="get" role="search" className="relative hidden lg:block">
            <label htmlFor="league-search" className="sr-only">{t('Search players, teams and news')}</label>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 opacity-70" />
            <input id="league-search" name="q" type="search" placeholder={t('Players, teams, news')} maxLength={80}
              className="h-9 w-56 rounded border border-white/15 bg-white/10 pr-3 pl-8 text-sm text-inherit placeholder:text-current placeholder:opacity-60 focus:border-transparent focus:bg-white focus:text-slate-900 focus:outline-none" />
          </form>
          <Link href={href(site, '/search')} aria-label={t('Search')} className="hidden size-10 items-center justify-center rounded hover:bg-white/10 md:flex lg:hidden"><Search className="size-5" aria-hidden /></Link>
          {both && <LanguageSwitch locale={locale} tone="brand" className="hidden md:inline-flex" />}
          {office.some(o => o.id === league.id) && (
            <Link href={`/office/${league.slug}`} className="hidden rounded px-3 py-2 text-sm font-semibold hover:bg-white/10 sm:block">{t('Office')}</Link>
          )}
          <AccountMenu viewer={viewer} officeLeagues={office} absolute={site.mode !== 'path'} locale={locale} />
          <MobileMenu items={nav} searchAction={href(site, '/search')} extra={both ? <LanguageSwitch locale={locale} tone="brand" className="w-full justify-center py-3 text-base ring-1 ring-inset ring-white/20" /> : undefined} />
        </div>
      </div>
      <LeagueNav items={nav} />
      <div aria-hidden className="h-[3px] bg-accent" />
    </header>
  );
}
