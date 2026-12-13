import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { gamesAround } from '@/lib/hockey/queries';
import { getCurrentSeason, href, type Site } from '@/lib/leagues';

/** Recent results and upcoming games across the top of every league page. */
export async function ScoreStrip({ site }: { site: Site }) {
  const season = await getCurrentSeason(site.league.id);
  const games = await gamesAround(site.league, season?.id ?? null);
  if (!games.length) return null;
  const regulation = site.league.rules.periods.count;
  const summaries = games.map(g => toSummary(g, href(site, `/games/${g.id}`), regulation));
  return (
    <div className="border-b border-slate-200 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-2.5 sm:px-6">
        <LiveGames games={summaries} topics={[`league:${site.league.id}`]} variant="strip" />
      </div>
    </div>
  );
}
