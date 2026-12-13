// A scoreboard card with more than the score: records, goal scorers, shots, stars, and links to
// the box score and the video. Used by the scores pages and team pages.
import Link from 'next/link';
import { PlayCircle } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { GameClock } from '@/components/live/GameClock';
import { LiveDot } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';
import type { ScoreGame } from '@/lib/site/scores';

function Status({ g, regulation, showDate }: { g: ScoreGame; regulation: number; showDate?: boolean }) {
  if (g.status === 'live') {
    return (
      <span className="flex items-center gap-1.5 font-semibold text-live">
        <LiveDot />
        <GameClock regulation={regulation} className="tabular-nums" clock={{
          status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
          clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
        }} />
      </span>
    );
  }
  const day = showDate ? `${formatDay(g.date, 'short')} · ` : '';
  if (g.status === 'final') return <span className="font-semibold text-slate-800">{day}{g.finalType === 'OT' ? 'Final/OT' : g.finalType === 'SO' ? 'Final/SO' : 'Final'}</span>;
  if (g.status === 'postponed') return <span className="font-semibold text-amber-700">{day}Postponed</span>;
  if (g.status === 'cancelled') return <span className="font-semibold text-slate-400">{day}Cancelled</span>;
  return <span className="font-medium text-slate-600">{day}{formatTime(g.time)}{g.ifNecessary ? ' · if necessary' : ''}</span>;
}

function TeamLine({ team, rec, score, show, won, shots }: {
  team: ScoreGame['home']; rec: string | null; score: number; show: boolean; won: boolean; shots: number | null;
}) {
  return (
    <div className="flex items-center gap-3">
      <TeamLogo team={team} size={32} />
      <div className="min-w-0 flex-1">
        <p className={cx('truncate leading-tight', won ? 'font-bold text-slate-900' : 'font-medium text-slate-700')}>{team.city} {team.name}</p>
        {(rec || shots != null) && (
          <p className="text-xs text-slate-500">{[rec, shots != null ? `${shots} shots` : null].filter(Boolean).join(' · ')}</p>
        )}
      </div>
      {show && <span className={cx('score text-3xl', won ? 'text-slate-900' : 'text-slate-400')}>{score}</span>}
    </div>
  );
}

export function ScoreCard({ g, gameHref, watchHref, regulation, showDate, leagueLabel }: {
  g: ScoreGame;
  gameHref: string;
  watchHref?: string | null;
  regulation: number;
  showDate?: boolean;
  leagueLabel?: string | null;
}) {
  const played = g.status === 'live' || g.status === 'final';
  const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
  const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
  const abbr = (tid: number) => (tid === g.homeTeamId ? g.home.abbr : g.away.abbr);
  return (
    <article className={cx('flex flex-col rounded-card border bg-white shadow-card', g.status === 'live' ? 'border-live/40 ring-1 ring-live/15' : 'border-slate-200/80')}>
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5 text-xs">
        <Status g={g} regulation={regulation} showDate={showDate} />
        <span className="flex min-w-0 items-center gap-2 text-slate-500">
          {g.gameType === 'playoff' && <span className="font-semibold uppercase tracking-wide text-accent">Playoffs{g.gameNumber ? ` · G${String(g.gameNumber).replace(/\D/g, '') || g.gameNumber}` : ''}</span>}
          {g.gameType === 'exhibition' && <span className="font-semibold uppercase tracking-wide">Exhibition</span>}
          {leagueLabel && <span className="font-semibold uppercase tracking-wide">{leagueLabel}</span>}
          {!leagueLabel && g.venueName && <span className="hidden truncate sm:inline">{g.venueName}</span>}
        </span>
      </div>
      <div className="space-y-2.5 px-4 py-3.5" aria-live={g.status === 'live' ? 'polite' : undefined}>
        <TeamLine team={g.away} rec={g.awayRec} score={g.awayScore} show={played} won={awayWon} shots={played && g.shots ? g.shots.away : null} />
        <TeamLine team={g.home} rec={g.homeRec} score={g.homeScore} show={played} won={homeWon} shots={played && g.shots ? g.shots.home : null} />
      </div>
      {(g.scorers.length > 0 || g.stars.length > 0) && (
        <div className="space-y-1 border-t border-slate-100 px-4 py-2.5 text-xs text-slate-600">
          {g.scorers.map(s => (
            <p key={s.teamId}><span className="font-semibold text-slate-800">{abbr(s.teamId)}</span> {s.text}</p>
          ))}
          {g.stars.length > 0 && <p><span className="font-semibold text-slate-800">Stars</span> {g.stars.map((s, i) => `${i + 1}. ${s}`).join('  ')}</p>}
        </div>
      )}
      <div className="mt-auto flex items-center gap-4 border-t border-slate-100 px-4 py-2 text-sm">
        <Link href={gameHref} className="font-semibold text-brand hover:underline">
          {played ? 'Box score' : g.status === 'scheduled' ? 'Preview' : 'Game details'}
        </Link>
        {watchHref && g.hasVideo && (g.status === 'live' || g.status === 'final') && (
          <Link href={watchHref} className="flex items-center gap-1 font-semibold text-slate-600 hover:text-slate-900">
            <PlayCircle className="size-4 text-accent" aria-hidden /> {g.status === 'live' ? 'Watch live' : 'Replay'}
          </Link>
        )}
      </div>
    </article>
  );
}
