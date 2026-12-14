// The players-of-the-week (or month) picture of a league: 1080×1080, or 1200×630 with
// ?format=wide; ?type=jpeg for a JPEG (Instagram takes nothing else), ?download=1 to save it.
// Only approved picks are drawn. Under /api so it works on every league address.
import type { NextRequest } from 'next/server';
import { isIsoDay } from '@/lib/dates';
import { isPeriod } from '@/lib/people/star-rules';
import { asDownload, asJpeg } from '@/lib/social/jpeg';
import { starsFileName, starsImage } from '@/lib/social/stars-image';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: RouteContext<'/api/og/stars/[league]/[period]/[start]'>) {
  const { league, period, start } = await ctx.params;
  if (!/^[a-z0-9-]{1,64}$/.test(league) || !isPeriod(period) || !isIsoDay(start)) return new Response('Not found', { status: 404 });
  const sp = req.nextUrl.searchParams;
  const jpeg = sp.get('type') === 'jpeg';
  try {
    let res = await starsImage(league, period, start, { wide: sp.get('format') === 'wide', version: sp.get('v') });
    if (!res) return new Response('Not found', { status: 404, headers: { 'cache-control': 'public, max-age=60' } });
    if (jpeg) res = await asJpeg(res);
    return sp.get('download') ? asDownload(res, starsFileName(period, start, jpeg)) : res;
  } catch (err) {
    console.error('[stars-image]', (err as Error).message);
    return new Response('Could not draw this picture', { status: 500, headers: { 'cache-control': 'no-store' } });
  }
}
