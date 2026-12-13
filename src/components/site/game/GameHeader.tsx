// The game centre's scoreboard: both teams with their records, the score, and the clock (live),
// the result (final) or the start time, then the date, the arena and the crowd.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { GameClock } from '@/components/live/GameClock';
import { LiveDot } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';
import type { GameRow, TeamLite } from '@/lib/hockey/queries';

function Side({ team, record, href, score, show, won, align }: {
  team: TeamLite; record: string | null; href: string; score: number; show: boolean; won: boolean; align: 'left' | 'right';
}) {
  return (
    <div className={cx('flex min-w-0 items-center gap-3 sm:gap-5', align === 'right' ? 'flex-row-reverse text-right' : '')}>
      <div className={cx('flex min-w-0 flex-col items-center gap-2 sm:flex-row sm:gap-4', align === 'right' ? 'sm:flex-row-reverse' : '')}>
        <Link href={href} className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-white shadow-md transition-transform hover:scale-105 sm:size-20">
          <TeamLogo team={team} size={48} />
        </Link>
        <div className={cx('min-w-0 text-center', align === 'right' ? 'sm:text-right' : 'sm:text-left')}>
          <p className="hidden text-xs font-semibold uppercase tracking-[0.14em] opacity-75 sm:block">{team.city}</p>
          <Link href={href} className="block font-display text-lg font-extrabold uppercase leading-tight hover:underline sm:text-2xl">
            <span className="sm:hidden">{team.abbr || team.name}</span>
            <span className="hidden sm:inline">{team.name}</span>
          </Link>
          {record && <p className="text-xs opacity-75">{record}</p>}
        </div>
      </div>
      {show && <span className={cx('score ml-auto text-5xl sm:hidden', align === 'right' && 'ml-0 mr-auto', won ? '' : 'opacity-60')}>{score}</span>}
    </div>
  );
}

export function GameHeader({ g, home, away, homeRecord, awayRecord, teamHref, regulation, label, venue }: {
  g: GameRow;
  home: TeamLite;
  away: TeamLite;
  homeRecord: string | null;
  awayRecord: string | null;
  teamHref: (slug: string) => string;
  regulation: number;
  /** "Playoffs · Game 3", "Exhibition" */
  label: string | null;
  venue: { name: string; address: string | null } | null;
}) {
  const show = g.status === 'live' || g.status === 'final';
  const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
  const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
  let status: React.ReactNode;
  if (g.status === 'live') {
    status = (
      <span className="inline-flex items-center gap-2 rounded-full bg-live px-3 py-1 text-sm font-bold text-white">
        <LiveDot className="bg-white" />
        <GameClock regulation={regulation} className="tabular-nums" clock={{
          status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
          clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
        }} />
      </span>
    );
  } else if (g.status === 'final') {
    status = <span className="text-sm font-bold uppercase tracking-wider">{g.finalType === 'OT' ? 'Final/OT' : g.finalType === 'SO' ? 'Final/SO' : 'Final'}</span>;
  } else if (g.status === 'postponed' || g.status === 'cancelled') {
    status = <span className="rounded-full bg-amber-400 px-3 py-1 text-sm font-bold uppercase text-amber-950">{g.status === 'postponed' ? 'Postponed' : 'Cancelled'}</span>;
  } else {
    status = <span className="font-display text-3xl font-extrabold sm:text-4xl">{formatTime(g.time)}</span>;
  }
  return (
    <div className="relative overflow-hidden bg-brand text-brand-contrast">
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-40 [background:radial-gradient(36rem_16rem_at_0%_0%,color-mix(in_oklab,var(--accent)_55%,transparent),transparent_70%),radial-gradient(36rem_16rem_at_100%_100%,color-mix(in_oklab,var(--accent)_35%,transparent),transparent_70%)]" />
      <div className="relative mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
        <p className="text-center text-xs font-semibold uppercase tracking-[0.16em] opacity-80">
          {label ? `${label} · ` : ''}{formatDay(g.date, 'long')}
        </p>
        <div className="mt-5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 sm:gap-6">
          <Side team={away} record={awayRecord} href={teamHref(away.slug)} score={g.awayScore} show={show} won={awayWon} align="left" />
          <div className="flex flex-col items-center gap-2 text-center" aria-live={g.status === 'live' ? 'polite' : undefined}>
            {show && (
              <p className="score hidden items-center gap-4 text-7xl sm:flex" aria-label={`${away.name} ${g.awayScore}, ${home.name} ${g.homeScore}`}>
                <span className={cx(!awayWon && g.status === 'final' && 'opacity-60')}>{g.awayScore}</span>
                <span className="text-4xl opacity-40">–</span>
                <span className={cx(!homeWon && g.status === 'final' && 'opacity-60')}>{g.homeScore}</span>
              </p>
            )}
            {status}
            {!show && g.status === 'scheduled' && <span className="text-xs uppercase tracking-wider opacity-70">{formatDay(g.date, 'short')}</span>}
          </div>
          <Side team={home} record={homeRecord} href={teamHref(home.slug)} score={g.homeScore} show={show} won={homeWon} align="right" />
        </div>
        {(venue || g.attendance) && (
          <p className="mt-5 text-center text-sm opacity-80">
            {venue?.name}
            {venue?.address && <span className="hidden sm:inline"> · {venue.address}</span>}
            {g.attendance ? `${venue ? ' · ' : ''}Attendance ${g.attendance.toLocaleString('en-CA')}` : ''}
          </p>
        )}
      </div>
    </div>
  );
}
