// /sites/<team>/... on a league's own address (its subdomain or domain): the team's website lives at
// its own address, so send the visitor there. (On the platform's address, proxy.ts shows the team's
// website at /<league>/sites/<team> itself.)
import { notFound, redirect } from 'next/navigation';
import { siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';
import { teamSiteUrls } from '@/lib/site/teamsite';

export default async function TeamSiteRedirect({ params, searchParams }: PageProps<'/[league]/sites/[team]/[[...rest]]'>) {
  const { league: seg, team: key, rest } = await params;
  const site = await siteOr404(seg);
  const team = await findTeam(site.league.id, key);
  const url = team ? (await teamSiteUrls(site.league)).get(team.id)?.url : null;
  if (!team || !url) notFound();
  const path = (rest ?? []).map(p => encodeURIComponent(p)).join('/');
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === 'string') q.set(k, v);
  redirect(`${url}${path ? `/${path}` : ''}${q.size ? `?${q}` : ''}`);
}
