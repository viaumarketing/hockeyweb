// A team's own website: the team's colours and logo, its own menu, the league it belongs to in a
// bar above, and its partners and contacts below. Rendered by the [league] layout when the address
// is a team's (its domain, <team>--<league>.<BASE_DOMAIN> or /<league>/sites/<team>).
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { CSSProperties, ReactNode } from 'react';
import { Ticket } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AccountMenu } from '@/components/layout/AccountMenu';
import { PlatformMark } from '@/components/layout/PlatformMark';
import { LanguageSwitch } from '@/components/league/LanguageSwitch';
import { LeagueMark } from '@/components/league/LeagueMark';
import { LeagueNav, MobileMenu } from '@/components/league/LeagueNav';
import { SOCIAL_LABEL } from '@/components/site/SeasonSelect';
import { SponsorBand, telHref } from '@/components/site/team/TeamCards';
import { officeLeaguesFor } from '@/lib/auth/office';
import { getViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { offersSwitch, siteT } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';
import { richText } from '@/lib/site/i18n';
import { mapUrl } from '@/lib/site/links';
import { siteMenu } from '@/lib/site/pages';
import { hasPublicPhotos } from '@/lib/site/photos';
import { leagueBase, siteTeam, teamCanonical, teamSponsors, teamVenue } from '@/lib/site/teamsite';
import { mediaUrl } from '@/lib/storage-url';
import { cleanUrl, contrastText, safeColor } from '@/lib/text';

export async function teamSiteMetadata(site: Site): Promise<Metadata> {
  const [team, t] = await Promise.all([siteTeam(site), siteT(site.league)]);
  if (!team) return {};
  const full = `${team.city} ${team.name}`;
  const logo = mediaUrl(team.logoKey);
  return {
    title: { default: full, template: `%s · ${team.name}` },
    description: t('The official website of the {team} of the {league}: schedule, results, roster, stats, news and tickets.', { team: full, league: site.league.name }),
    ...(logo ? { icons: { icon: logo } } : {}),
    openGraph: { siteName: full, images: logo ? [logo] : undefined },
    // the site answers at several addresses (domain, subdomain, path): search engines index its main one
    alternates: { canonical: (await teamCanonical(site)) ?? undefined },
  };
}

export async function TeamSiteShell({ site, hasMoves, children }: { site: Site; hasMoves: boolean; children: ReactNode }) {
  const { league } = site;
  const team = await siteTeam(site);
  if (!team) notFound();
  // custom domains don't share the platform's sign-in cookie
  const viewer = site.mode === 'domain' ? null : await getViewer();
  const [office, sponsors, venue, lb, platform, t] = await Promise.all([
    officeLeaguesFor(viewer),
    teamSponsors(league.id, team.id),
    teamVenue(league.id, team.homeVenueId),
    leagueBase(site),
    platformName(),
    siteT(league),
  ]);
  const primary = safeColor(team.primaryColor, '#0b2346');
  const accent = safeColor(team.secondaryColor, '#f2c14e');
  const style = {
    '--brand': primary,
    '--brand-contrast': contrastText(primary),
    '--accent': accent,
    '--accent-contrast': contrastText(accent),
  } as CSSProperties;
  const full = `${team.city} ${team.name}`;
  const tickets = cleanUrl(team.ticketsUrl);
  const social = Object.entries(team.social || {}).map(([k, v]) => [k, cleanUrl(v as string)] as const).filter((x): x is readonly [string, string] => !!x[1]);
  // the team's photo albums, and the pages and links the office adds to this site's menu
  const [hasPhotos, added] = await Promise.all([hasPublicPhotos(league.id, team.id), siteMenu(site, t.locale)]);
  const nav = [
    { href: href(site, '/'), label: t('Home'), exact: true },
    { href: href(site, '/schedule'), label: t('Schedule') },
    { href: href(site, '/roster'), label: t('Roster') },
    { href: href(site, '/stats'), label: t('Stats') },
    { href: href(site, '/standings'), label: t('Standings') },
    { href: href(site, '/news'), label: t('News') },
    ...(hasPhotos ? [{ href: href(site, '/photos'), label: t('Photos') }] : []),
    ...(hasMoves ? [{ href: href(site, '/transactions'), label: t('Transactions') }] : []),
    { href: href(site, '/about'), label: t('Team info') },
    ...added.map(m => ({ href: m.href, label: m.label })),
  ];
  const leagueLinks = [
    ['Scores', '/scores'], ['Standings', '/standings'], ['Stats', '/stats'], ['Teams', '/teams'], ['News', '/news'],
  ] as const;
  // the bar above: the league's pages, "League scores"...
  const LEAGUE_LINK: Record<string, string> = { Scores: 'League scores', Standings: 'League standings', Stats: 'League stats' };
  const foot = 'hover:underline';
  // the link to the other language, when the league offers both
  const both = offersSwitch(league.settings);

  return (
    <div style={style} className="league-site flex min-h-dvh flex-col">
      <div className="bg-slate-950 text-xs text-white/75">
        <div className="mx-auto flex h-9 max-w-7xl items-center gap-4 px-4 sm:px-6">
          <a href={lb} className="flex min-w-0 items-center gap-2 hover:text-white">
            <LeagueMark league={league} size={20} />
            <span className="truncate">{richText(t, 'Proud member of the {league}', { league: <strong className="font-semibold text-white">{league.name}</strong> })}</span>
          </a>
          <nav aria-label={league.name} className="ml-auto hidden shrink-0 items-center gap-4 sm:flex">
            {leagueLinks.slice(0, 3).map(([label, p]) => <a key={p} href={href(lb, p)} className="hover:text-white">{t(LEAGUE_LINK[label])}</a>)}
          </nav>
        </div>
      </div>

      <header className="relative z-30 bg-brand text-brand-contrast">
        <div className="mx-auto flex h-[4.5rem] max-w-7xl items-center gap-3 px-4 sm:h-24 sm:px-6">
          <Link href={href(site, '/')} className="flex min-w-0 items-center gap-3 sm:gap-4">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-white shadow-[0_4px_16px_-4px_rgb(0_0_0/0.45)] sm:size-16">
              <TeamLogo team={team} size={34} className="sm:hidden" />
              <TeamLogo team={team} size={46} className="hidden sm:block" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[0.8125rem] font-medium opacity-80 sm:text-sm">{team.city}</span>
              <span className="block truncate font-display text-[1.625rem] font-extrabold uppercase leading-none sm:text-[2.25rem]">{team.name}</span>
            </span>
          </Link>
          <div className="ml-auto flex items-center gap-2">
            {tickets ? (
              <a href={tickets} target="_blank" rel="noopener noreferrer" className="hidden h-9 items-center gap-1.5 rounded bg-accent px-3.5 text-sm font-bold text-accent-contrast hover:brightness-110 sm:inline-flex">
                <Ticket className="size-4" aria-hidden /> {t('Tickets')}
              </a>
            ) : team.ticketsInfo ? (
              <Link href={href(site, '/about#tickets')} className="hidden h-9 items-center gap-1.5 rounded bg-accent px-3.5 text-sm font-bold text-accent-contrast hover:brightness-110 sm:inline-flex">
                <Ticket className="size-4" aria-hidden /> {t('Tickets')}
              </Link>
            ) : null}
            {both && <LanguageSwitch locale={t.locale} tone="brand" className="hidden md:inline-flex" />}
            {office.some(o => o.id === league.id) && (
              <Link href={`/office/${league.slug}/teams/${team.id}`} className="hidden rounded-lg px-3 py-1.5 text-sm font-semibold opacity-90 hover:bg-white/10 sm:block">{t('Office')}</Link>
            )}
            <AccountMenu viewer={viewer} officeLeagues={office} absolute={site.mode !== 'path'} locale={t.locale} />
            <MobileMenu items={nav} extra={both ? <LanguageSwitch locale={t.locale} tone="brand" className="w-full justify-center py-3 text-base ring-1 ring-inset ring-white/20" /> : undefined} />
          </div>
        </div>
        <LeagueNav items={nav} />
        <div aria-hidden className="h-[3px] bg-accent" />
      </header>

      <main className="flex-1">{children}</main>

      <footer className="mt-16">
        <SponsorBand sponsors={sponsors} t={t} />
        <div aria-hidden className="h-[3px] bg-accent" />
        <div className="bg-brand-deep text-sm text-brand-contrast">
          <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
            <div>
              <Link href={href(site, '/')} className="flex items-center gap-3">
                <span className="flex size-14 shrink-0 items-center justify-center rounded-full bg-white"><TeamLogo team={team} size={40} /></span>
                <span className="font-display text-xl font-extrabold uppercase leading-tight">{full}</span>
              </Link>
              <p className="mt-3 opacity-80">{t('The official website of the {team}.', { team: full })}</p>
              {social.length > 0 && (
                <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 font-semibold">
                  {social.map(([k, v]) => <a key={k} href={v} target="_blank" rel="noopener noreferrer" className={foot}>{SOCIAL_LABEL[k] || k}</a>)}
                </p>
              )}
            </div>
            <nav aria-label={t('Team')}>
              <h2 className="font-display text-lg font-extrabold uppercase">{t('Team')}</h2>
              <ul className="mt-2 space-y-1.5 opacity-85">
                {nav.slice(1).map(n => <li key={n.href}><Link href={n.href} className={foot}>{n.label}</Link></li>)}
                {(tickets || team.ticketsInfo) && <li><Link href={href(site, '/about#tickets')} className={foot}>{t('Tickets')}</Link></li>}
              </ul>
            </nav>
            <div>
              {venue && (
                <>
                  <h2 className="font-display text-lg font-extrabold uppercase">{t('Home arena')}</h2>
                  <p className="mt-2 font-semibold">{venue.name}</p>
                  {(venue.address || venue.city) && <p className="opacity-80">{[venue.address, venue.city].filter(Boolean).join(', ')}</p>}
                  <a href={mapUrl(venue.name, venue.address, venue.city)} target="_blank" rel="noopener noreferrer" className={`mt-1 inline-block opacity-85 ${foot}`}>{t('Map and directions')}</a>
                </>
              )}
              {(team.email || team.phone) && (
                <>
                  <h2 className={`font-display text-lg font-extrabold uppercase ${venue ? 'mt-5' : ''}`}>{t('Contact')}</h2>
                  {team.email && <a href={`mailto:${team.email}`} className={`mt-2 block break-all opacity-85 ${foot}`}>{team.email}</a>}
                  {team.phone && <a href={telHref(team.phone)} className={`mt-1 block opacity-85 ${foot}`}>{team.phone}</a>}
                </>
              )}
            </div>
            <nav aria-label={t('League')}>
              <h2 className="flex items-center gap-2 font-display text-lg font-extrabold uppercase">
                <LeagueMark league={league} size={22} /> {league.shortName || league.name}
              </h2>
              <ul className="mt-2 space-y-1.5 opacity-85">
                {leagueLinks.map(([label, p]) => <li key={p}><a href={href(lb, p)} className={foot}>{t(label)}</a></li>)}
                <li><a href={lb} className={foot}>{t('League website')}</a></li>
              </ul>
            </nav>
          </div>
          <div className="border-t border-current/15">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs opacity-80 sm:px-6">
              <p>{t('© {year} {team}. A member club of the {league}.', { year: new Date().getFullYear(), team: full, league: league.name })}</p>
              <p>
                {t('Powered by')}{' '}
                <a href={env.appUrl} className="inline-flex items-center gap-1 align-middle font-semibold hover:underline">
                  <PlatformMark size={16} lazy />{platform}
                </a>
              </p>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
