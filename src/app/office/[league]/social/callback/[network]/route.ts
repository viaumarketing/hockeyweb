// Where Facebook and X send the league's admin back after they sign in: one fixed address per
// network for every league (/office/_/social/callback/meta and /x, registered in the platform's app
// on each network); the league comes from the sealed cookie the sign-in started with.
import { redirect } from 'next/navigation';
import type { NextRequest } from 'next/server';
import { withFlash } from '@/lib/forms';
import { adminOffice } from '@/lib/people/context';
import { finishMeta, finishX, type Finished } from '@/lib/social/connect';
import { endTrip, isOAuthNetwork } from '@/lib/social/oauth';
import { SocialError } from '@/lib/social/rules';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, ctx: RouteContext<'/office/[league]/social/callback/[network]'>) {
  const { network } = await ctx.params;
  if (!isOAuthNetwork(network)) return new Response('Not found', { status: 404 });
  const sp = req.nextUrl.searchParams;
  const name = network === 'meta' ? 'Facebook' : 'X';
  const trip = await endTrip(network, sp.get('state'));
  if (!trip) redirect(withFlash('/my', { err: `That ${name} sign-in ran out of time or didn’t start here. Connect again from the league office’s social media page.` }));
  const o = await adminOffice(trip.slug);
  const back = `${o.base}/social`;
  if (o.league.id !== trip.leagueId || o.viewer.id !== trip.userId) redirect(withFlash(back, { err: 'Someone else started that sign-in. Connect again.' }));
  const code = sp.get('code');
  if (!code) {
    const denied = /denied|cancel/i.test(`${sp.get('error') ?? ''} ${sp.get('error_reason') ?? ''}`);
    redirect(withFlash(back, { err: `${name} didn’t connect: ${denied ? 'posting wasn’t allowed' : 'the sign-in didn’t finish'}. Connect again and allow the platform to post.` }));
  }
  let done: Finished;
  try {
    done = network === 'meta' ? await finishMeta(o, code) : await finishX(o, code, trip.verifier);
  } catch (err) {
    if (!(err instanceof SocialError)) console.error(`[social] connecting ${name} failed:`, err);
    done = { err: err instanceof SocialError ? err.message : `Something went wrong connecting to ${name}. Try again in a few minutes.` };
  }
  redirect(done.next ? done.next : withFlash(back, { ok: done.ok, err: done.err }));
}
