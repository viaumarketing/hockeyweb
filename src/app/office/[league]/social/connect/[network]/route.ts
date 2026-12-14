// Start connecting a Facebook Page (with its Instagram account) or an X account: the league's admin
// is sent to the network to sign in and allow posting; the network sends them back to the callback.
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { withFlash } from '@/lib/forms';
import { adminOffice } from '@/lib/people/context';
import { metaLoginUrl, metaReady } from '@/lib/social/meta';
import { callbackUrl, isOAuthNetwork, startTrip } from '@/lib/social/oauth';
import { pkce, xLoginUrl, xReady } from '@/lib/social/x';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: RouteContext<'/office/[league]/social/connect/[network]'>) {
  const { league: slug, network } = await ctx.params;
  if (!isOAuthNetwork(network)) return new Response('Not found', { status: 404 });
  const o = await adminOffice(slug);
  const back = `${o.base}/social`;
  const who = { leagueId: o.league.id, slug: o.league.slug, userId: o.viewer.id };
  if (network === 'meta') {
    if (!metaReady()) redirect(withFlash(back, { err: 'Facebook and Instagram aren’t set up on this platform yet. Add a webhook to post through Zapier or Make instead.' }));
    const trip = await startTrip({ network, ...who });
    redirect(metaLoginUrl({ redirectUri: callbackUrl('meta'), state: trip.state }));
  }
  if (!xReady()) redirect(withFlash(back, { err: 'X isn’t set up on this platform yet. Add a webhook to post through Zapier or Make instead.' }));
  const { verifier, challenge } = pkce();
  const trip = await startTrip({ network, ...who, verifier });
  redirect(xLoginUrl({ redirectUri: callbackUrl('x'), state: trip.state, challenge }));
}
