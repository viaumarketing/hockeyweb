// GET /api/v2/leagues/:slug/drafts: the league's public drafts, live ones first, with how many picks are made.
import { draftJson } from '@/lib/draft/json';
import { leagueDrafts } from '@/lib/draft/read';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { apiBase, apiLeague, json, preflight, route } from '@/lib/site/api';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (_url, { slug }) => {
  const league = await apiLeague(slug);
  const [list, site] = await Promise.all([leagueDrafts(league.id, { publicOnly: true }), leagueAbsoluteUrl(league)]);
  const running = list.some(d => d.status === 'live' || d.status === 'paused');
  return json({ drafts: list.map(d => draftJson(d, site, apiBase(league))) }, running ? 0 : 60);
});
