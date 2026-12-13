// /sitemap.xml for whichever address asks: a league's own domain or subdomain lists that league's
// site; the platform lists its own pages and the leagues it hosts at /<slug>.
import type { MetadataRoute } from 'next';
import { env } from '@/lib/env';
import { leagueAbsoluteUrl, listLeagues } from '@/lib/leagues';
import { leagueForHost, requestHost } from '@/lib/site/host';
import { leagueSitemap, teamSitemap } from '@/lib/site/sitemap';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const target = await leagueForHost(await requestHost());
  if (target?.teamId) return teamSitemap(target.league, target.teamId, target.origin);
  if (target) return leagueSitemap(target.league, target.origin, '');
  const origin = env.appUrl;
  const leagues = await listLeagues();
  // a league with an address of its own is listed in that address's sitemap
  const here = (await Promise.all(leagues.map(async l => ((await leagueAbsoluteUrl(l)).startsWith(`${origin}/`) ? l : null)))).filter(l => !!l);
  const perLeague = await Promise.all(here.map(l => leagueSitemap(l, origin, `/${l.slug}`)));
  return [
    { url: origin, changeFrequency: 'daily', priority: 1 },
    { url: `${origin}/scores`, changeFrequency: 'hourly', priority: 0.9 },
    { url: `${origin}/leagues`, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${origin}/api/v2`, changeFrequency: 'monthly', priority: 0.3 },
    ...perLeague.flat(),
  ];
}
