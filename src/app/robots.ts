// /robots.txt for whichever address asks: crawl the public pages, not the API, embeds, offices or
// accounts, and find the sitemap on the same address.
import type { MetadataRoute } from 'next';
import { env } from '@/lib/env';
import { leagueForHost, requestHost } from '@/lib/site/host';

export default async function robots(): Promise<MetadataRoute.Robots> {
  const target = await leagueForHost(await requestHost());
  const origin = target?.origin ?? env.appUrl;
  return {
    rules: [{
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/embed/', '/office', '/admin', '/score', '/account', '/my', '/login', '/signup', '/checkout'],
    }],
    sitemap: `${origin}/sitemap.xml`,
  };
}
