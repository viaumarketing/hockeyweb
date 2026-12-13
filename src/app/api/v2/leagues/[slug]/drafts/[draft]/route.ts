// GET /api/v2/leagues/:slug/drafts/:draft (its slug or id): one public draft with every pick, the
// pick on the clock and the next ones.
import { draftJson, draftMaxAge, onTheClockJson, pickJson } from '@/lib/draft/json';
import { draftBoard, findDraft } from '@/lib/draft/read';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { ApiError, apiBase, apiLeague, json, preflight, route } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string; draft: string }>(async (_url, { slug, draft }) => {
  const league = await apiLeague(slug);
  const d = await findDraft(league.id, draft, { publicOnly: true });
  if (!d) throw new ApiError(404, 'There is no draft with that slug.');
  const [b, site] = await Promise.all([draftBoard(d), leagueAbsoluteUrl(league)]);
  return json({
    draft: { ...draftJson({ ...d, picks: b.totals.picks, made: b.totals.made }, site, apiBase(league)), description: d.description },
    onTheClock: onTheClockJson(b),
    upNext: b.draft.status === 'complete' ? [] : b.upcoming.map(pickJson),
    picks: b.picks.map(pickJson),
  }, draftMaxAge(d.status));
});
