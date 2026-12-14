// Embed: the latest results and the next games of the league or one team (?team=). ?show=results
// or ?show=upcoming lists one of the two; ?limit= sets how many games (8 by default, 30 at most),
// with half as many results when both are shown.
import type { Metadata } from 'next';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { EmbedFrame } from '@/components/site/embed/EmbedFrame';
import { cx } from '@/lib/cx';
import { todayIn } from '@/lib/dates';
import { scheduleFor, type ScheduleGame } from '@/lib/hockey/queries';
import { translator } from '@/lib/i18n';
import { getCurrentSeason, getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import { embedLimit, scheduleShow, showHeader } from '@/lib/site/embed';
import { dayText, statusLine, timeText } from '@/lib/site/i18n';
import { embedT } from '@/lib/site/language';
import { one } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params, searchParams }: PageProps<'/embed/[league]/schedule'>): Promise<Metadata> {
  const league = await getLeagueBySlug((await params).league);
  return { title: (league ? embedT(league, await searchParams) : translator('en'))('Schedule') };
}

export default async function EmbedSchedule({ params, searchParams }: PageProps<'/embed/[league]/schedule'>) {
  const league = (await getLeagueBySlug((await params).league))!;
  const sp = await searchParams;
  const t = embedT(league, sp);
  const [season, site, team] = await Promise.all([getCurrentSeason(league.id), leagueAbsoluteUrl(league), findTeam(league.id, one(sp.team))]);
  const show = scheduleShow(sp.show);
  const limit = embedLimit(sp.limit, 8, 30);
  const header = showHeader('schedule', sp.header);
  const title = team ? t('{team} schedule', { team: team.name }) : t('Schedule');
  const more = { href: team ? `${site}/teams/${team.slug}?tab=schedule` : `${site}/schedule`, label: t('Full schedule') };
  const today = todayIn(league.timezone);
  const all = season ? await scheduleFor(league, season.id, team ? { teamId: team.id } : {}) : [];
  const results = show === 'upcoming' ? [] : all.filter(g => g.status === 'final').slice(-(show === 'both' ? Math.ceil(limit / 2) : limit));
  const upcoming = show === 'results' ? [] : all.filter(g => g.status === 'live' || (g.status === 'scheduled' && g.date >= today)).slice(0, limit);
  const live = upcoming.some(g => g.status === 'live');
  const regulation = league.rules.periods.count;

  const row = (g: ScheduleGame) => {
    const played = g.status === 'live' || g.status === 'final';
    const side = (tm: ScheduleGame['home'], score: number, won: boolean) => (
      <span className={cx('flex min-w-0 items-center gap-1.5', g.status === 'final' && !won && 'text-slate-500')}>
        <TeamLogo team={tm} size={18} />
        <span className={cx('min-w-0 flex-1 truncate', won ? 'font-bold' : 'font-medium')}>{tm.city} {tm.name}</span>
        {played && <span className="score text-sm">{score}</span>}
      </span>
    );
    return (
      <li key={g.id}>
        <a href={`${site}/games/${g.id}`} target="_blank" rel="noopener" className="flex items-center gap-3 px-3 py-2 hover:bg-slate-50">
          <span className="w-16 shrink-0 text-xs text-slate-500">{dayText(t, g.date, 'short')}</span>
          <span className="min-w-0 flex-1 space-y-0.5">
            {side(g.away, g.awayScore, g.status === 'final' && g.awayScore > g.homeScore)}
            {side(g.home, g.homeScore, g.status === 'final' && g.homeScore > g.awayScore)}
          </span>
          <span className={cx('w-16 shrink-0 text-right text-xs font-semibold', g.status === 'live' ? 'text-live' : 'text-slate-500')}>
            {g.status === 'scheduled' ? timeText(t, g.time) : statusLine(t, g, regulation)}
          </span>
        </a>
      </li>
    );
  };
  const heading = 'bg-slate-50 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-slate-600';

  return (
    <EmbedFrame league={league} site={site} lang={t.locale} header={header} title={title} more={more}>
      {live && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={30} />}
      {!season ? (
        <p className="px-3 py-8 text-center text-slate-500">{t("The season hasn't started yet.")}</p>
      ) : !results.length && !upcoming.length ? (
        <p className="px-3 py-8 text-center text-slate-500">{t('No games on the schedule yet.')}</p>
      ) : (
        <>
          {results.length > 0 && (
            <section aria-label={t('Results')}>
              {show === 'both' && <h2 className={heading}>{t('Results')}</h2>}
              <ul className="divide-y divide-slate-100">{results.map(row)}</ul>
            </section>
          )}
          {upcoming.length > 0 && (
            <section aria-label={t('Coming up')} aria-live={live ? 'polite' : undefined}>
              {show === 'both' && <h2 className={heading}>{t('Coming up')}</h2>}
              <ul className="divide-y divide-slate-100">{upcoming.map(row)}</ul>
            </section>
          )}
        </>
      )}
    </EmbedFrame>
  );
}
