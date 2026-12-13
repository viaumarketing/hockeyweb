// A score card: both teams, the score, and the clock or start time. Used on its own in pages and
// inside the live lists (LiveGames) that update it as goals go in.
import Link from 'next/link';
import { Video } from 'lucide-react';
import { LiveDot } from '@/components/ui/Badge';
import { GameClock } from '@/components/live/GameClock';
import { cx } from '@/lib/cx';
import { DAYS, addDays, dayOfWeek, formatDay, formatTime } from '@/lib/dates';
import type { GameSummary } from './summary';
import { TeamLogo } from './TeamLogo';

function StatusLine({ g, compact }: { g: GameSummary; compact?: boolean }) {
  if (g.status === 'live') {
    return (
      <span className="flex items-center gap-1.5 font-semibold text-live">
        <LiveDot />
        <GameClock clock={g} regulation={g.regulation} className="tabular-nums" />
      </span>
    );
  }
  if (g.status === 'final') {
    return <span className="font-semibold text-slate-700">{g.finalType === 'OT' ? 'Final/OT' : g.finalType === 'SO' ? 'Final/SO' : 'Final'}</span>;
  }
  if (g.status === 'postponed') return <span className="font-semibold text-amber-600">Postponed</span>;
  if (g.status === 'cancelled') return <span className="font-semibold text-slate-400">Cancelled</span>;
  return (
    <span className="text-slate-500">
      {!compact && `${formatDay(g.date, 'short')}, `}
      {formatTime(g.time)}
      {g.ifNecessary && ', if necessary'}
    </span>
  );
}

function Row({ team, score, show, dim, compact }: { team: GameSummary['home']; score: number; show: boolean; dim: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <TeamLogo team={team} size={compact ? 22 : 28} />
      <span className={cx('min-w-0 flex-1 truncate font-display font-extrabold uppercase', compact ? 'text-[0.9375rem]' : 'text-[1.0625rem]', dim ? 'text-slate-500' : 'text-slate-900')}>
        {compact ? team.abbr || team.name : `${team.city ? `${team.city} ` : ''}${team.name}`}
      </span>
      {show && <span className={cx('score', compact ? 'text-lg' : 'text-[1.75rem]', dim ? 'text-slate-400' : 'text-slate-900')}>{score}</span>}
    </div>
  );
}

export function GameCard({ g, compact, className }: { g: GameSummary; compact?: boolean; className?: string }) {
  const show = g.status === 'live' || g.status === 'final';
  const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
  const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
  return (
    <Link
      href={g.href}
      className={cx(
        'group block rounded-card border bg-white transition-colors hover:border-slate-400',
        g.status === 'live' ? 'border-live/50 ring-1 ring-live/20' : 'border-line',
        compact ? 'w-44 shrink-0 px-3 py-2.5' : 'px-4 py-3.5',
        className,
      )}
    >
      <div className={cx('mb-2 flex items-center justify-between gap-2', compact ? 'text-[0.6875rem]' : 'text-xs')}>
        <StatusLine g={g} compact={compact} />
        <span className="flex items-center gap-1.5 text-slate-400">
          {g.hasVideo && <Video className="size-3.5" aria-label="Video" />}
          {g.leagueLabel && <span className="font-semibold">{g.leagueLabel}</span>}
          {!g.leagueLabel && g.gameType === 'playoff' && <span className="rounded-sm bg-accent px-1.5 py-px font-bold text-accent-contrast">Playoffs</span>}
        </span>
      </div>
      <div className="space-y-1.5">
        <Row team={g.away} score={g.awayScore} show={show} dim={g.status === 'final' && !awayWon} compact={compact} />
        <Row team={g.home} score={g.homeScore} show={show} dim={g.status === 'final' && !homeWon} compact={compact} />
      </div>
    </Link>
  );
}

/** The day a run of games in the score ticker is played: "Today", "Yesterday" or "Sat Dec 12". */
export function tickerDay(date: string, today?: string): { top: string; bottom?: string } {
  if (today) {
    if (date === today) return { top: 'Today' };
    if (date === addDays(today, -1)) return { top: 'Yesterday' };
    if (date === addDays(today, 1)) return { top: 'Tomorrow' };
  }
  return { top: DAYS[dayOfWeek(date)], bottom: formatDay(date, 'day') };
}

/** A game in the score ticker across the top of the league site: flat, two lines, the score at the right. */
export function TickerGame({ g }: { g: GameSummary }) {
  const show = g.status === 'live' || g.status === 'final';
  const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
  const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
  const line = (team: GameSummary['home'], score: number, won: boolean) => (
    <span className="flex items-center gap-2">
      <TeamLogo team={team} size={18} />
      <span className={cx('flex-1 font-display text-[0.9375rem] font-bold uppercase leading-none', won || !show ? 'text-slate-900' : 'text-slate-500')}>
        {team.abbr || team.name}
      </span>
      {show && <span className={cx('score text-[1.0625rem]', won || g.status === 'live' ? 'text-slate-900' : 'text-slate-400')}>{score}</span>}
    </span>
  );
  return (
    <Link
      href={g.href}
      className={cx(
        'group block w-36 shrink-0 border-r border-line px-3 py-2 transition-colors hover:bg-slate-50',
        g.status === 'live' && 'bg-red-50/60',
      )}
    >
      <span className="mb-1.5 flex items-center justify-between gap-2 text-[0.6875rem] font-bold uppercase leading-none">
        {g.status === 'live' ? (
          <span className="flex items-center gap-1 text-live"><LiveDot /><GameClock clock={g} regulation={g.regulation} className="tabular-nums" /></span>
        ) : g.status === 'final' ? (
          <span className="text-slate-700">{g.finalType === 'OT' ? 'Final/OT' : g.finalType === 'SO' ? 'Final/SO' : 'Final'}</span>
        ) : g.status === 'postponed' ? (
          <span className="text-amber-700">Postponed</span>
        ) : g.status === 'cancelled' ? (
          <span className="text-slate-400">Cancelled</span>
        ) : (
          <span className="text-slate-600">{formatTime(g.time)}</span>
        )}
        {g.hasVideo && <Video className="size-3.5 text-slate-400" aria-label="Video" />}
      </span>
      <span className="block space-y-1">
        {line(g.away, g.awayScore, awayWon)}
        {line(g.home, g.homeScore, homeWon)}
      </span>
    </Link>
  );
}
