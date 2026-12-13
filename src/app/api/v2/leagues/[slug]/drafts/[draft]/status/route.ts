// GET /api/v2/leagues/:slug/drafts/:draft/status: what a ticker needs to follow a draft: its status,
// the pick on the clock with the seconds left, and the last pick. Never cached.
import { onTheClockJson, pickJson } from '@/lib/draft/json';
import { draftBoard, findDraft } from '@/lib/draft/read';
import { ApiError, apiLeague, json, preflight, route } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; draft: string }>(async (_url, { slug, draft }) => {
  const league = await apiLeague(slug);
  const d = await findDraft(league.id, draft, { publicOnly: true });
  if (!d) throw new ApiError(404, 'There is no draft with that slug.');
  const b = await draftBoard(d);
  return json({
    id: d.id,
    status: d.status,
    onTheClock: onTheClockJson(b),
    lastPick: b.recent[0] ? pickJson(b.recent[0]) : null,
    picks: b.totals.picks,
    made: b.totals.made,
    passed: b.totals.passed,
    serverTime: new Date().toISOString(),
  }, 0);
});
