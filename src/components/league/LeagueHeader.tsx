import Link from 'next/link';
import { Search } from 'lucide-react';
import { AccountMenu } from '@/components/layout/AccountMenu';
import { officeLeaguesFor } from '@/lib/auth/office';
import { getViewer } from '@/lib/auth/viewer';
import { hasPublicDraft } from '@/lib/draft/read';
import { href, type Site } from '@/lib/leagues';
import { LeagueMark } from './LeagueMark';
import { LeagueNav } from './LeagueNav';

export async function LeagueHeader({ site, hasPlayoffs, hasVideo, hasMoves = false }: { site: Site; hasPlayoffs: boolean; hasVideo: boolean; hasMoves?: boolean }) {
  const { league } = site;
  // custom domains don't share the platform's sign-in cookie
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const office = await officeLeaguesFor(viewer);
  const hasDraft = await hasPublicDraft(league.id);
  const nav = [
    { href: href(site, '/'), label: 'Home', exact: true },
    { href: href(site, '/scores'), label: 'Scores' },
    { href: href(site, '/standings'), label: 'Standings' },
    { href: href(site, '/stats'), label: 'Stats' },
    { href: href(site, '/teams'), label: 'Teams' },
    ...(hasPlayoffs ? [{ href: href(site, '/playoffs'), label: 'Playoffs' }] : []),
    { href: href(site, '/news'), label: 'News' },
    ...(hasMoves ? [{ href: href(site, '/transactions'), label: 'Transactions' }] : []),
    ...(hasDraft ? [{ href: href(site, '/draft'), label: 'Draft' }] : []),
    ...(hasVideo ? [{ href: href(site, '/watch'), label: 'Watch' }] : []),
  ];
  return (
    <header className="bg-brand text-brand-contrast">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-3 px-4 sm:px-6">
        <Link href={href(site, '/')} className="flex min-w-0 items-center gap-3">
          <LeagueMark league={league} size={40} />
          <span className="min-w-0">
            <span className="block truncate font-display text-xl font-extrabold uppercase leading-tight tracking-wide sm:text-2xl">{league.shortName || league.name}</span>
            {league.tagline && <span className="hidden truncate text-xs opacity-75 sm:block">{league.tagline}</span>}
          </span>
        </Link>
        <div className="ml-auto flex items-center gap-2">
          <form action={href(site, '/search')} method="get" role="search" className="hidden md:block">
            <label htmlFor="league-search" className="sr-only">Search players, teams and news</label>
            <input id="league-search" name="q" type="search" placeholder="Search" maxLength={80}
              className="h-8 w-40 rounded-lg border-0 bg-white/15 px-3 text-sm text-inherit placeholder:text-current placeholder:opacity-70 focus:bg-white focus:text-slate-900 focus:outline-none lg:w-52" />
          </form>
          <Link href={href(site, '/search')} aria-label="Search" className="rounded-lg p-1.5 opacity-90 hover:bg-white/10 md:hidden"><Search className="size-5" aria-hidden /></Link>
          {office.some(o => o.id === league.id) && (
            <Link href={`/office/${league.slug}`} className="hidden rounded-lg px-3 py-1.5 text-sm font-semibold opacity-90 hover:bg-white/10 sm:block">Office</Link>
          )}
          <AccountMenu viewer={viewer} officeLeagues={office} absolute={site.mode !== 'path'} />
        </div>
      </div>
      <LeagueNav items={nav} />
    </header>
  );
}
