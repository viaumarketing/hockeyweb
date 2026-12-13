import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { CSSProperties } from 'react';
import { LeagueFooter } from '@/components/league/LeagueFooter';
import { LeagueHeader } from '@/components/league/LeagueHeader';
import { ScoreStrip } from '@/components/league/ScoreStrip';
import { SitePaused } from '@/components/league/SitePaused';
import { TeamRail } from '@/components/league/TeamRail';
import { GoalToasts } from '@/components/live/GoalToasts';
import { TeamSiteShell, teamSiteMetadata } from '@/components/site/teamsite/TeamSiteShell';
import { isLeagueStaff } from '@/lib/auth/permissions';
import { getViewer } from '@/lib/auth/viewer';
import { leaguePlanState } from '@/lib/billing/standing';
import { getCurrentSeason, href, resolveSite } from '@/lib/leagues';
import { leagueFeatures } from '@/lib/leagues/features';
import { mediaUrl } from '@/lib/storage-url';
import { contrastText, safeColor } from '@/lib/text';

export async function generateMetadata({ params }: LayoutProps<'/[league]'>): Promise<Metadata> {
  const site = await resolveSite((await params).league);
  if (!site) return {};
  if (site.teamId) return teamSiteMetadata(site);
  const l = site.league;
  const logo = mediaUrl(l.logoKey);
  return {
    title: { default: l.name, template: `%s · ${l.shortName || l.name}` },
    description: l.tagline || `Scores, standings, stats and news from the ${l.name}.`,
    // without a logo the platform's icon stays (an undefined key would remove it)
    ...(logo ? { icons: { icon: logo } } : {}),
    openGraph: { siteName: l.name, images: logo ? [logo] : undefined },
    // the league's own installable app (its name, colours and logo)
    manifest: href(site, '/site.webmanifest'),
    appleWebApp: { title: l.shortName || l.name },
  };
}

export default async function LeagueLayout({ children, params }: LayoutProps<'/[league]'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  const { league } = site;
  const staff = isLeagueStaff(await getViewer(), league.id);
  if (league.status === 'hidden' && !staff) notFound();
  const { standing } = await leaguePlanState(league.id);
  const primary = safeColor(league.primaryColor, '#0b2346');
  const accent = safeColor(league.secondaryColor, '#c8102e');
  const style = {
    '--brand': primary,
    '--brand-contrast': contrastText(primary),
    '--accent': accent,
    '--accent-contrast': contrastText(accent),
  } as CSSProperties;
  // a plan that ran out (and its grace period): the public sees a pause page, the league's staff the site
  if (standing.sitePaused && !staff) return <div style={style} className="league-site"><SitePaused league={league} /></div>;
  const season = await getCurrentSeason(league.id);
  const features = await leagueFeatures(league.id, season?.id ?? null);
  // a team's own website: its own colours, menu and footer
  if (site.teamId) return <TeamSiteShell site={site} hasMoves={features.hasMoves}>{children}</TeamSiteShell>;
  return (
    <div style={style} className="league-site flex min-h-dvh flex-col">
      {standing.sitePaused && (
        <p className="bg-red-600 px-4 py-2 text-center text-sm font-semibold text-white">
          This site is paused for the public: only the league&apos;s staff see it. Renew the plan in the office, under Plan &amp; billing.
        </p>
      )}
      <TeamRail site={site} />
      <LeagueHeader site={site} hasPlayoffs={features.hasPlayoffs} hasVideo={features.hasVideo} hasMoves={features.hasMoves} />
      <ScoreStrip site={site} />
      <main className="flex-1">{children}</main>
      <LeagueFooter site={site} />
      <GoalToasts leagueId={league.id} gameBase={href(site, '/games/')} />
    </div>
  );
}
