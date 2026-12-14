// A schedule as a list of days, each with its games: start time or result, both teams, the arena
// and a link to the game. Used by the schedule page and the embeds.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { GameClock } from '@/components/live/GameClock';
import { LiveDot } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import type { ScheduleGame } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { dayText, finalText, timeText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export function groupByDay<G extends { date: string }>(list: G[]): { date: string; games: G[] }[] {
  const out: { date: string; games: G[] }[] = [];
  for (const g of list) {
    const last = out[out.length - 1];
    if (last && last.date === g.date) last.games.push(g);
    else out.push({ date: g.date, games: [g] });
  }
  return out;
}

function Status({ g, regulation, t }: { g: ScheduleGame; regulation: number; t: Translator }) {
  if (g.status === 'live') {
    return (
      <span className="flex items-center gap-1.5 font-semibold text-live">
        <LiveDot />
        <GameClock regulation={regulation} clock={{
          status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
          clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
        }} />
      </span>
    );
  }
  if (g.status === 'final') return <span className="font-semibold text-slate-800">{finalText(t, g.finalType === 'OT' || g.finalType === 'SO' ? g.finalType : null)}</span>;
  if (g.status === 'postponed') return <span className="font-semibold text-amber-700">{t('Postponed')}</span>;
  if (g.status === 'cancelled') return <span className="font-semibold text-slate-400">{t('Cancelled')}</span>;
  return <span className="font-medium text-slate-700">{timeText(t, g.time)}</span>;
}

function Side({ team, score, show, won, teamHref }: { team: ScheduleGame['home']; score: number; show: boolean; won: boolean; teamHref?: string }) {
  const name = <span className={cx('truncate', won ? 'font-bold text-slate-900' : 'font-medium text-slate-700')}>{team.city} {team.name}</span>;
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <TeamLogo team={team} size={24} />
      {teamHref ? <Link href={teamHref} className="min-w-0 truncate hover:underline">{name}</Link> : name}
      {show && <span className={cx('score ml-auto pl-2 text-lg', won ? 'text-slate-900' : 'text-slate-400')}>{score}</span>}
    </div>
  );
}

export async function ScheduleDay({ date, games, gameHref, teamHref, regulation, today, id, t: given }: {
  date: string;
  games: ScheduleGame[];
  gameHref: (id: number) => string;
  teamHref?: (slug: string) => string;
  regulation: number;
  today?: string;
  id?: string;
  t?: Translator;
}) {
  const t = await siteText(given);
  return (
    <section id={id} aria-labelledby={`day-${date}`} className="card scroll-mt-24 overflow-hidden">
      <h3 id={`day-${date}`} className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-4 py-2 font-display text-sm font-bold uppercase tracking-wide text-slate-700">
        <span>{dayText(t, date, 'long')}</span>
        {today === date && <span className="rounded-full bg-accent px-2 py-0.5 text-[0.6875rem] text-accent-contrast">{t('Today')}</span>}
      </h3>
      <ul className="divide-y divide-slate-100">
        {games.map(g => {
          const played = g.status === 'live' || g.status === 'final';
          const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
          const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
          return (
            <li key={g.id} className={cx('grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[6.5rem_minmax(0,1fr)_minmax(0,12rem)_6.5rem]', g.status === 'live' && 'bg-live/[0.04]')}>
              <div className="text-sm">
                <Status g={g} regulation={regulation} t={t} />
                {g.gameType !== 'regular' && (
                  <span className={cx('mt-0.5 block text-[0.6875rem] font-semibold uppercase tracking-wide', g.gameType === 'playoff' ? 'text-accent' : 'text-slate-500')}>
                    {g.gameType === 'playoff' ? (g.ifNecessary ? t('Playoffs · if nec.') : t('Playoffs')) : t('Exhibition')}
                  </span>
                )}
              </div>
              <div className="min-w-0 space-y-1.5">
                <Side team={g.away} score={g.awayScore} show={played} won={awayWon} teamHref={teamHref?.(g.away.slug)} />
                <Side team={g.home} score={g.homeScore} show={played} won={homeWon} teamHref={teamHref?.(g.home.slug)} />
              </div>
              <div className="col-start-2 truncate text-xs text-slate-500 sm:col-start-auto sm:text-sm">{g.venueName ?? ''}</div>
              <div className="col-start-2 sm:col-start-auto sm:text-right">
                <Link href={gameHref(g.id)} className="text-sm font-semibold text-brand hover:underline">
                  {played ? t('Box score') : g.status === 'scheduled' ? t('Preview') : t('Details')}
                  <span className="sr-only">{t(': {away} at {home}, {date}', { away: g.away.name, home: g.home.name, date: dayText(t, g.date, 'medium') })}</span>
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
