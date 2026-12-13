// A score card: both teams, the score, and the clock or start time. Used on its own in pages and
// inside the live lists (LiveGames) that update it as goals go in.
import Link from 'next/link';
import { Video } from 'lucide-react';
import { LiveDot } from '@/components/ui/Badge';
import { GameClock } from '@/components/live/GameClock';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';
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
      {!compact && `${formatDay(g.date, 'short')} · `}
      {formatTime(g.time)}
      {g.ifNecessary && ' · if necessary'}
    </span>
  );
}

function Row({ team, score, show, won, compact }: { team: GameSummary['home']; score: number; show: boolean; won: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <TeamLogo team={team} size={compact ? 22 : 28} />
      <span className={cx('min-w-0 flex-1 truncate', compact ? 'text-sm' : 'text-[0.9375rem]', won ? 'font-bold text-slate-900' : 'font-medium text-slate-700')}>
        {compact ? team.abbr || team.name : `${team.city ? `${team.city} ` : ''}${team.name}`}
      </span>
      {show && <span className={cx('score', compact ? 'text-lg' : 'text-2xl', won ? 'text-slate-900' : 'text-slate-400')}>{score}</span>}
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
        'group block rounded-xl border bg-white transition-shadow hover:shadow-lift',
        g.status === 'live' ? 'border-live/40 ring-1 ring-live/20' : 'border-slate-200',
        compact ? 'w-44 shrink-0 px-3 py-2.5' : 'px-4 py-3.5',
        className,
      )}
    >
      <div className={cx('mb-2 flex items-center justify-between gap-2', compact ? 'text-[0.6875rem]' : 'text-xs')}>
        <StatusLine g={g} compact={compact} />
        <span className="flex items-center gap-1.5 text-slate-400">
          {g.hasVideo && <Video className="size-3.5" aria-label="Video" />}
          {g.leagueLabel && <span className="font-semibold uppercase tracking-wide">{g.leagueLabel}</span>}
          {!g.leagueLabel && g.gameType === 'playoff' && <span className="font-semibold uppercase tracking-wide text-accent">Playoffs</span>}
        </span>
      </div>
      <div className="space-y-1.5">
        <Row team={g.away} score={g.awayScore} show={show} won={awayWon} compact={compact} />
        <Row team={g.home} score={g.homeScore} show={show} won={homeWon} compact={compact} />
      </div>
    </Link>
  );
}
