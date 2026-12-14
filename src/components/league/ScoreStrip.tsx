import { LiveGames } from '@/components/hockey/LiveGames';
import { toSummary } from '@/components/hockey/summary';
import { gamesAround } from '@/lib/hockey/queries';
import Link from 'next/link';
import { todayIn } from '@/lib/dates';
import { siteT } from '@/lib/i18n/server';
import { getCurrentSeason, href, type Site } from '@/lib/leagues';

/** The score ticker: recent results and the next games across the top of every league page. */
export async function ScoreStrip({ site }: { site: Site }) {
  const season = await getCurrentSeason(site.league.id);
  const games = await gamesAround(site.league, season?.id ?? null);
  if (!games.length) return null;
  const regulation = site.league.rules.periods.count;
  const summaries = games.map(g => toSummary(g, href(site, `/games/${g.id}`), regulation));
  const t = await siteT(site.league);
  return (
    <div className="border-b border-line bg-white">
      <div className="mx-auto flex max-w-7xl items-stretch sm:px-6">
        <LiveGames games={summaries} topics={[`league:${site.league.id}`]} variant="ticker" today={todayIn(site.league.timezone)} className="min-w-0 flex-1 border-l border-line" />
        <Link href={href(site, '/scores')} className="hidden shrink-0 items-center border-x border-line px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 hover:text-slate-900 sm:flex">
          {t('All scores')}
        </Link>
      </div>
    </div>
  );
}
