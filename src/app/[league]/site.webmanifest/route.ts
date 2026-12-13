// The league site's web app manifest: a phone or tablet installs the league's site as its own app,
// under the league's name, colours and logo. The league layout links it; the platform's pages keep
// the platform's manifest (app/manifest.webmanifest).
import { href, resolveSite } from '@/lib/leagues';
import { safeColor } from '@/lib/text';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: RouteContext<'/[league]/site.webmanifest'>) {
  const site = await resolveSite((await params).league);
  if (!site || site.league.status !== 'active') return new Response('Not found', { status: 404 });
  const l = site.league;
  const start = href(site, '/');
  const short = l.shortName || l.abbreviation || l.name;
  const icon = (size: number, purpose: 'any' | 'maskable') => ({ src: href(site, `/app-icon/${size}${purpose === 'maskable' ? '?maskable=1' : ''}`), sizes: `${size}x${size}`, type: 'image/png', purpose });
  const manifest = {
    name: l.name,
    short_name: short.length > 12 ? short.slice(0, 12).trim() : short,
    description: l.tagline || `Scores, standings, stats and news from the ${l.name}.`,
    id: start,
    start_url: start,
    scope: start.endsWith('/') ? start : `${start}/`,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: safeColor(l.primaryColor, '#0b2346'),
    icons: [icon(192, 'any'), icon(512, 'any'), icon(512, 'maskable')],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' },
  });
}
