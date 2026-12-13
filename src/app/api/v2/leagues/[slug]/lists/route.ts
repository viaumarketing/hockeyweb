// GET /api/v2/leagues/:slug/lists: the player lists the league publishes (protected, affiliate...).
import { apiBase, apiLeague, json, preflight, route } from '@/lib/site/api';
import { publicLists } from '@/lib/site/lists';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<{ slug: string }>(async (_url, { slug }) => {
  const league = await apiLeague(slug);
  const lists = await publicLists(league.id);
  return json({
    lists: lists.map(l => ({ name: l.name, slug: l.slug, kind: l.kind, description: l.description, maxPerTeam: l.maxSize, players: l.total, url: `${apiBase(league)}/lists/${l.slug}` })),
  }, 300);
});
