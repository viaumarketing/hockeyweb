// GET /api/v2/leagues/:slug/news.rss?team=: the league's (or a team's) news as an RSS feed.
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { absolute, apiBase, apiLeague, file, preflight, route } from '@/lib/site/api';
import { rssFeed } from '@/lib/site/feeds';
import { newsList } from '@/lib/site/news';
import { findTeam } from '@/lib/site/teams';
import { mediaUrl } from '@/lib/storage-url';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (url, { slug }) => {
  const league = await apiLeague(slug);
  const teamKey = url.searchParams.get('team');
  const team = teamKey ? await findTeam(league.id, teamKey) : null;
  const [items, site] = await Promise.all([newsList(league.id, { teamId: team?.id, limit: 30 }), leagueAbsoluteUrl(league)]);
  const body = rssFeed({
    title: team ? `${team.city} ${team.name} · ${league.name}` : `${league.name} News`,
    link: team ? `${site}/teams/${team.slug}` : `${site}/news`,
    description: team ? `News about the ${team.city} ${team.name}.` : `The latest from the ${league.name}.`,
    self: `${apiBase(league)}/news.rss${team ? `?team=${encodeURIComponent(team.slug)}` : ''}`,
    items: items.map(n => ({
      title: n.title,
      link: `${site}/news/${n.slug}`,
      summary: n.summary,
      publishedAt: n.publishedAt,
      author: n.author,
      category: n.kind === 'recap' ? 'Game recap' : n.team ? `${n.team.city} ${n.team.name}` : null,
      image: absolute(mediaUrl(n.imageKey)),
    })),
  });
  return file(body, 'application/rss+xml; charset=utf-8', 600);
});
