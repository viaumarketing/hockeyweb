import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { CSSProperties } from 'react';
import { LeagueFooter } from '@/components/league/LeagueFooter';
import { LeagueHeader } from '@/components/league/LeagueHeader';
import { ScoreStrip } from '@/components/league/ScoreStrip';
import { TeamSiteShell, teamSiteMetadata } from '@/components/site/teamsite/TeamSiteShell';
import { isLeagueStaff } from '@/lib/auth/permissions';
import { getViewer } from '@/lib/auth/viewer';
import { getCurrentSeason, resolveSite } from '@/lib/leagues';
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
  };
}

export default async function LeagueLayout({ children, params }: LayoutProps<'/[league]'>) {
  const site = await resolveSite((await params).league);
  if (!site) notFound();
  const { league } = site;
  if (league.status === 'hidden' && !isLeagueStaff(await getViewer(), league.id)) notFound();
  const primary = safeColor(league.primaryColor, '#0b2346');
  const accent = safeColor(league.secondaryColor, '#c8102e');
  const style = {
    '--brand': primary,
    '--brand-contrast': contrastText(primary),
    '--accent': accent,
    '--accent-contrast': contrastText(accent),
  } as CSSProperties;
  const season = await getCurrentSeason(league.id);
  const features = await leagueFeatures(league.id, season?.id ?? null);
  // a team's own website: its own colours, menu and footer
  if (site.teamId) return <TeamSiteShell site={site} hasMoves={features.hasMoves}>{children}</TeamSiteShell>;
  return (
    <div style={style} className="flex min-h-dvh flex-col">
      <LeagueHeader site={site} hasPlayoffs={features.hasPlayoffs} hasVideo={features.hasVideo} hasMoves={features.hasMoves} />
      <ScoreStrip site={site} />
      <main className="flex-1">{children}</main>
      <LeagueFooter site={site} />
    </div>
  );
}
