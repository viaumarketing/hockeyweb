// GET /api/v2/leagues: every listed league, with its teams, current season and live games.
import { leagueAbsoluteUrl, listLeagues } from '@/lib/leagues';
import { json, leagueJson, preflight, route } from '@/lib/site/api';
import { leagueFacts } from '@/lib/site/platform';
import { liveCounts } from '@/lib/site/scores';

export const dynamic = 'force-dynamic';
export const OPTIONS = preflight;

export const GET = route<Record<string, never>>(async () => {
  const leagues = await listLeagues();
  const ids = leagues.map(l => l.id);
  const [live, facts, sites] = await Promise.all([liveCounts(ids), leagueFacts(ids), Promise.all(leagues.map(l => leagueAbsoluteUrl(l)))]);
  return json({
    leagues: leagues.map((l, i) => ({
      ...leagueJson(l, sites[i]),
      teams: facts.get(l.id)?.teams ?? 0,
      season: facts.get(l.id)?.season ?? null,
      liveGames: live.get(l.id) ?? 0,
    })),
  }, 60);
});
