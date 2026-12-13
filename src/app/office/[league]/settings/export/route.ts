// The league's data as a zip, for its admins (Settings → Sign-in & data): a CSV file for each kind
// of row, its settings as JSON. Made from one snapshot and streamed as it's written.
import { displayName } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { platformName } from '@/lib/commerce/settings';
import { todayIn } from '@/lib/dates';
import { leagueExportStream } from '@/lib/office/league-export';
import { adminOffice } from '@/lib/people/context';

export const dynamic = 'force-dynamic';

export async function GET(_req: Request, ctx: RouteContext<'/office/[league]/settings/export'>) {
  const o = await adminOffice((await ctx.params).league);
  // each copy reads the whole league: a few an hour is plenty
  if (!(await allow(`league-export:${o.league.id}`, 6, 3600))) {
    return new Response('The league’s data was downloaded several times in the last hour. Try again later.', { status: 429, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  console.info(`[office] league ${o.league.id} data copy downloaded by user ${o.viewer.id}`);
  const body = leagueExportStream(o.league, { by: displayName(o.viewer), platform: await platformName() });
  return new Response(body, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${o.league.slug}-data-${todayIn(o.league.timezone)}.zip"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
