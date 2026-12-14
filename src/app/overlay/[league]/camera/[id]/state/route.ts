// What a camera's score bar shows now (a ScoreBarPayload: game is null between games). Read by
// the overlay page; any origin may read it. Never cached.
import { cameraGameId, idOf, overlayCamera, overlayLeague, scoreBarState } from '@/components/video/score-bar/data';
import type { ScoreBarPayload } from '@/components/video/score-bar/logic';
import { CORS, preflight } from '@/lib/site/api';

export const dynamic = 'force-dynamic';

export const OPTIONS = preflight;

export async function GET(_req: Request, ctx: RouteContext<'/overlay/[league]/camera/[id]/state'>) {
  const p = await ctx.params;
  const headers = { ...CORS, 'Cache-Control': 'no-store' };
  const league = await overlayLeague(p.league);
  const id = idOf(p.id);
  const cam = league && id ? await overlayCamera(league, id) : null;
  if (!league || !cam) return Response.json({ error: 'There’s no camera at this address. Copy the address again from the office.' }, { status: 404, headers });
  const gameId = await cameraGameId(league, cam);
  const game = gameId ? await scoreBarState(league, gameId) : null;
  return Response.json({ serverNow: Date.now(), game } satisfies ScoreBarPayload, { headers });
}
