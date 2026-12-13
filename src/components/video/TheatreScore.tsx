'use client';
// The score above the theatre player, kept current as the scorekeeper enters goals.
import { useState } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { applyTicker, type GameSummary } from '@/components/hockey/summary';
import { GameClock } from '@/components/live/GameClock';
import { useLive } from '@/components/live/useLive';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';

function Side({ team, score, show, won, right }: { team: GameSummary['home']; score: number; show: boolean; won: boolean; right?: boolean }) {
  return (
    <div className={cx('flex min-w-0 flex-1 items-center gap-3', right && 'flex-row-reverse text-right')}>
      <TeamLogo team={team} size={44} className="shrink-0 drop-shadow" />
      <div className="min-w-0">
        <p className="hidden truncate text-xs font-medium uppercase tracking-wider text-white/55 sm:block">{team.city}</p>
        <p className={cx('truncate font-display text-lg font-bold uppercase leading-tight sm:text-2xl', won ? 'text-white' : 'text-white/85')}>
          <span className="sm:hidden">{team.abbr || team.name}</span><span className="hidden sm:inline">{team.name}</span>
        </p>
      </div>
      {show && <span className={cx('score ml-auto text-4xl sm:text-5xl', right && 'ml-0 mr-auto', won ? 'text-white' : 'text-white/55')}>{score}</span>}
    </div>
  );
}

export function TheatreScore({ game, topics }: { game: GameSummary; topics: string[] }) {
  const [g, setG] = useState(game);
  const [seen, setSeen] = useState(game);
  if (seen !== game) {
    setSeen(game);
    setG(game);
  }
  useLive(topics, (event, data) => {
    if (event === 'game') setG(cur => applyTicker(cur, data));
  });
  const show = g.status === 'live' || g.status === 'final';
  return (
    <div className="flex items-center gap-3 sm:gap-6" aria-live="polite">
      <Side team={g.away} score={g.awayScore} show={show} won={g.status === 'final' && g.awayScore > g.homeScore} />
      <div className="flex w-20 shrink-0 flex-col items-center text-center sm:w-28">
        {g.status === 'live' ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-live">
            <span aria-hidden className="size-1.5 animate-live rounded-full bg-live" /> Live
          </span>
        ) : null}
        <GameClock clock={g} regulation={g.regulation} className="text-sm font-semibold tabular-nums text-white/80" />
        {g.status === 'scheduled' && <span className="text-sm font-semibold text-white/80">{formatDay(g.date, 'short')}<br />{formatTime(g.time)}</span>}
      </div>
      <Side team={g.home} score={g.homeScore} show={show} won={g.status === 'final' && g.homeScore > g.awayScore} right />
    </div>
  );
}
