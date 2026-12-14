// The share picture of a game (1200×630; ?format=square for 1080×1080; ?type=jpeg for a JPEG), linked
// from the game page's metadata so a shared link shows the score. Under /api so it works on every league address.
import type { NextRequest } from 'next/server';
import { gameShareImage } from '@/lib/site/share-image';
import { asJpeg } from '@/lib/social/jpeg';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: RouteContext<'/api/og/game/[id]'>) {
  const { id } = await ctx.params;
  if (!/^\d{1,9}$/.test(id)) return new Response('Not found', { status: 404 });
  const sp = req.nextUrl.searchParams;
  try {
    const res = await gameShareImage(Number(id), { square: sp.get('format') === 'square', version: sp.get('v') });
    // ?type=jpeg: a JPEG, for Instagram (src/lib/social)
    if (res && sp.get('type') === 'jpeg') return await asJpeg(res);
    return res ?? new Response('Not found', { status: 404 });
  } catch (err) {
    console.error('[share-image]', (err as Error).message);
    return new Response('Could not draw this picture', { status: 500, headers: { 'cache-control': 'no-store' } });
  }
}
