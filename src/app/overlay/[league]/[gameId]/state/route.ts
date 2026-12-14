// What a game's score bar shows (a ScoreBarPayload), for the overlay page and the bar over the
// watch page, which may be on the league's own domain: any origin may read it. Never cached by
// the browser; the server keeps it until the game changes.
import { idOf, overlayLeague, scoreBarState } from '@/components/video/score-bar/data';
import type { ScoreBarPayload } from '@/components/video/score-bar/logic';
import { CORS, preflight } from '@/lib/site/api';

export const dynamic = 'force-dynamic';

export const OPTIONS = preflight;

export async function GET(_req: Request, ctx: RouteContext<'/overlay/[league]/[gameId]/state'>) {
  const p = await ctx.params;
  const headers = { ...CORS, 'Cache-Control': 'no-store' };
  const league = await overlayLeague(p.league);
  const id = idOf(p.gameId);
  const game = league && id ? await scoreBarState(league, id) : null;
  if (!game) return Response.json({ error: 'There’s no game at this address. Copy the address again from the office.' }, { status: 404, headers });
  return Response.json({ serverNow: Date.now(), game } satisfies ScoreBarPayload, { headers });
}
