'use client';
// Score cards that update themselves as games are scored (goals, clock, finals), from live
// updates for the leagues or games shown.
import { useState } from 'react';
import { useLive } from '@/components/live/useLive';
import { cx } from '@/lib/cx';
import { useLocale } from '@/lib/i18n/client';
import { GameCard, TickerGame, tickerDay } from './GameCard';
import { applyTicker, type GameSummary } from './summary';

export function LiveGames({ games, topics, variant = 'grid', className, empty, today }: {
  games: GameSummary[];
  topics: string[];
  variant?: 'grid' | 'strip' | 'list' | 'ticker';
  className?: string;
  empty?: React.ReactNode;
  /** the league's today, for the ticker's day labels */
  today?: string;
}) {
  const locale = useLocale();
  const [list, setList] = useState(games);
  const [seen, setSeen] = useState(games);
  if (seen !== games) {
    // the server sent a fresh list (navigation, refresh)
    setSeen(games);
    setList(games);
  }
  useLive(topics, (event, data) => {
    if (event !== 'game') return;
    setList(cur => cur.map(g => applyTicker(g, data)));
  });
  if (!list.length) return <>{empty ?? null}</>;
  if (variant === 'ticker') {
    // the games in a row, each day's run opened by its day
    return (
      <div className={cx('no-scrollbar flex overflow-x-auto', className)}>
        {list.map((g, i) => {
          const day = i === 0 || list[i - 1].date !== g.date ? tickerDay(g.date, today, locale) : null;
          return (
            <div key={g.id} className="flex shrink-0">
              {day && (
                <span className="flex w-[4.25rem] shrink-0 flex-col justify-center border-r border-line bg-slate-50 px-2.5 font-display uppercase leading-tight">
                  <span className="text-[0.9375rem] font-extrabold text-slate-900">{day.top}</span>
                  {day.bottom && <span className="text-xs font-semibold text-slate-500">{day.bottom}</span>}
                </span>
              )}
              <TickerGame g={g} />
            </div>
          );
        })}
      </div>
    );
  }
  if (variant === 'strip') {
    return (
      <div className={cx('no-scrollbar flex gap-2 overflow-x-auto', className)}>
        {list.map(g => <GameCard key={g.id} g={g} compact />)}
      </div>
    );
  }
  return (
    <div className={cx(variant === 'grid' ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3', className)}>
      {list.map(g => <GameCard key={g.id} g={g} />)}
    </div>
  );
}
