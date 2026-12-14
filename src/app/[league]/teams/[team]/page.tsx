// One team's page, by its slug (or id): /teams/stallions?tab=roster
import type { Metadata } from 'next';
import { permanentRedirect } from 'next/navigation';
import { TeamPage } from '@/components/site/team/TeamPage';
import { href } from '@/lib/leagues';
import { mediaUrl } from '@/lib/storage-url';
import { siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { siteCanonical } from '@/lib/site/teamsite';

export async function generateMetadata({ params }: PageProps<'/[league]/teams/[team]'>): Promise<Metadata> {
  const { league: seg, team: key } = await params;
  const site = await siteOr404(seg);
  const team = await findTeam(site.league.id, key);
  if (!team) return {};
  const logo = mediaUrl(team.logoKey);
  return {
    title: `${team.city} ${team.name}`,
    description: `${team.city} ${team.name} of the ${site.league.name}: schedule, results, roster and stats.`,
    // on the site's main address (a league's subdomain or domain, a team site's primary address)
    alternates: { canonical: await siteCanonical(site, `/teams/${team.slug}`) },
    openGraph: logo ? { images: [logo] } : undefined,
  };
}

export default async function TeamRoute({ params, searchParams }: PageProps<'/[league]/teams/[team]'>) {
  const { league: seg, team: key } = await params;
  const site = await siteOr404(seg);
  const team = await findTeam(site.league.id, key);
  // a team found by its id (or by a differently written slug) lives at its slug's address
  if (team && key !== team.slug) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(await searchParams)) if (typeof v === 'string') sp.set(k, v);
    permanentRedirect(`${href(site, `/teams/${team.slug}`)}${sp.size ? `?${sp}` : ''}`);
  }
  return <TeamPage site={site} teamKey={key} searchParams={await searchParams} />;
}
