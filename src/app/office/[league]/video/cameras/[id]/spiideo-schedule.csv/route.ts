// A Spiideo camera's season schedule as a CSV file: one broadcast per game the camera streams
// (cancelled and postponed games left out), to copy into "Add multiple broadcasts" in Spiideo Play
// or to schedule the broadcasts one by one. ?from= and ?to= pick the days (default: today to the end
// of the season). League admins only: the file holds the camera's stream key.
import { notFound } from 'next/navigation';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { leaguePlanState, notInPlan } from '@/lib/billing/standing';
import { getLeagueBySlug } from '@/lib/leagues';
import { billingLock, toId } from '@/lib/office/context';
import { slugify } from '@/lib/text';
import { leagueCamera } from '@/lib/video/office';
import { scheduleCsv } from '@/lib/video/spiideo';
import { defaultScheduleRange, spiideoSchedule } from '@/lib/video/spiideo-office';

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/video/cameras/[id]/spiideo-schedule.csv'>) {
  const p = await ctx.params;
  const league = await getLeagueBySlug(p.league);
  if (!league) notFound();
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const plan = await leaguePlanState(league.id);
  if (!plan.has('video')) {
    return new Response(notInPlan('Game video', plan.plan?.name), { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  const cam = await leagueCamera(league.id, toId(p.id) ?? 0);
  if (!cam) notFound();
  const q = new URL(req.url).searchParams;
  const range = await defaultScheduleRange(league, { from: q.get('from'), to: q.get('to') });
  const s = await spiideoSchedule(league, cam, range);
  const name = `${slugify(`${league.slug} ${s.venue ?? cam.name} spiideo ${range.from} ${range.to}`, 120)}.csv`;
  return new Response(scheduleCsv(s.games, s.setup), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
