// The web app manifest: lets a phone or tablet install the platform as an app, under its name and
// icon. Only the platform's own pages link to it ((platform)/layout.tsx): a league site is the
// league's, not the platform's app.
import { BRAND } from '@/lib/brand';
import { platformName } from '@/lib/commerce/settings';

export const dynamic = 'force-dynamic';

export async function GET() {
  const name = await platformName();
  const manifest = {
    name,
    short_name: name.length > 12 ? name.slice(0, 12).trim() : name,
    description: 'Live scores, stats and video for hockey leagues.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: BRAND.black,
    theme_color: BRAND.black,
    icons: [
      { src: '/brand/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/brand/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/brand/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' },
  });
}
