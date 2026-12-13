// GET /api/v2/leagues/:slug/news?team=&kind=story|recap&limit=&offset=: published stories, newest first.
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { absolute, ApiError, apiLeague, intQuery, json, preflight, route, teamJson } from '@/lib/site/api';
import { newsList } from '@/lib/site/news';
import { findTeam } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const q = url.searchParams;
  const teamKey = q.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  if (teamKey && !team) throw new ApiError(404, 'The league has no team with that slug or id.');
  const kind = q.get('kind');
  if (kind && kind !== 'story' && kind !== 'recap') throw new ApiError(400, 'kind is story or recap.');
  const limit = intQuery(url, 'limit', 20, 1, 100);
  const offset = intQuery(url, 'offset', 0, 0, 100_000);
  const [items, site] = await Promise.all([newsList(league.id, { teamId: team?.id, kind: kind as 'story' | 'recap' | null, limit: limit + 1, offset }), leagueAbsoluteUrl(league)]);
  return json({
    news: items.slice(0, limit).map(n => ({
      id: n.id, slug: n.slug, title: n.title, summary: n.summary, kind: n.kind, author: n.author,
      publishedAt: n.publishedAt ? n.publishedAt.toISOString() : null,
      image: absolute(mediaUrl(n.imageKey)), team: n.team ? teamJson(n.team) : null, gameId: n.gameId,
      url: `${site}/news/${n.slug}`,
    })),
    more: items.length > limit,
  }, 120);
});
