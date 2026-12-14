// Embed: a league's scoreboard for a day (?date=, default today), or one team's games (?team=).
// Refreshes itself while games are live.
import type { Metadata } from 'next';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { qs } from '@/components/site/Filters';
import { EmbedFrame } from '@/components/site/embed/EmbedFrame';
import { cx } from '@/lib/cx';
import { todayIn } from '@/lib/dates';
import { translator } from '@/lib/i18n';
import { getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import { pickDay } from '@/lib/site/days';
import { showHeader } from '@/lib/site/embed';
import { dayText, statusLine } from '@/lib/site/i18n';
import { embedT } from '@/lib/site/language';
import { dayParam, one } from '@/lib/site/params';
import { dayGames, leagueGameDates } from '@/lib/site/scores';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params, searchParams }: PageProps<'/embed/[league]/scoreboard'>): Promise<Metadata> {
  const league = await getLeagueBySlug((await params).league);
  return { title: (league ? embedT(league, await searchParams) : translator('en'))('Scores') };
}

const ORDER: Record<string, number> = { live: 0, scheduled: 1, final: 2 };

export default async function EmbedScoreboard({ params, searchParams }: PageProps<'/embed/[league]/scoreboard'>) {
  const league = (await getLeagueBySlug((await params).league))!;
  const sp = await searchParams;
  const t = embedT(league, sp);
  const today = todayIn(league.timezone);
  const team = await findTeam(league.id, one(sp.team));
  const [dates, site] = await Promise.all([leagueGameDates(league.id), leagueAbsoluteUrl(league)]);
  const pick = pickDay(dates, dayParam(sp.date), today);
  const games = (await dayGames(league, pick.date))
    .filter(g => !team || g.homeTeamId === team.id || g.awayTeamId === team.id)
    .sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3));
  const live = games.some(g => g.status === 'live');
  const regulation = league.rules.periods.count;
  const link = (d: string) => `?${qs({ date: d, team: team?.slug ?? null }).slice(1)}`;
  const nav = (
    <nav aria-label={t('Choose a day')} className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold">
      {pick.prev ? <a href={link(pick.prev)} className="text-brand hover:underline">← {dayText(t, pick.prev, 'short')}</a> : <span />}
      <span className="text-slate-700">{pick.date === today ? t('Today') : dayText(t, pick.date, 'medium')}</span>
      {pick.next ? <a href={link(pick.next)} className="text-brand hover:underline">{dayText(t, pick.next, 'short')} →</a> : <span />}
    </nav>
  );
  return (
    <EmbedFrame league={league} site={site} lang={t.locale} header={showHeader('scoreboard', sp.header)} title={team ? team.name : t('Scores')} nav={nav} more={{ href: `${site}/scores?date=${pick.date}`, label: t('Full scoreboard') }}>
      {(live || (pick.date === today && games.some(g => g.status === 'scheduled'))) && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={live ? 30 : 120} />}
      {games.length === 0 ? (
        <p className="px-3 py-8 text-center text-slate-500">{pick.date === today ? t('No games today.') : t('No games on this day.')}</p>
      ) : (
        <ul className="divide-y divide-slate-100" aria-live={live ? 'polite' : undefined}>
          {games.map(g => {
            const played = g.status === 'live' || g.status === 'final';
            const side = (tm: typeof g.home, score: number, won: boolean) => (
              <div className={cx('flex items-center gap-2', g.status === 'final' && !won && 'text-slate-500')}>
                <TeamLogo team={tm} size={20} />
                <span className={cx('min-w-0 flex-1 truncate', won ? 'font-bold' : 'font-medium')}>{tm.city} {tm.name}</span>
                {played && <span className="score text-base">{score}</span>}
              </div>
            );
            return (
              <li key={g.id}>
                <a href={`${site}/games/${g.id}`} target="_blank" rel="noopener" className="flex items-center gap-3 px-3 py-2.5 hover:bg-slate-50">
                  <div className="min-w-0 flex-1 space-y-1">
                    {side(g.away, g.awayScore, g.status === 'final' && g.awayScore > g.homeScore)}
                    {side(g.home, g.homeScore, g.status === 'final' && g.homeScore > g.awayScore)}
                  </div>
                  <span className={cx('w-20 shrink-0 text-right text-xs font-semibold', g.status === 'live' ? 'text-live' : 'text-slate-500')}>
                    {statusLine(t, g, regulation)}
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </EmbedFrame>
  );
}
