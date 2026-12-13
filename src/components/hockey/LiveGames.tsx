'use client';
// Score cards that update themselves as games are scored (goals, clock, finals), from live
// updates for the leagues or games shown.
import { useState } from 'react';
import { useLive } from '@/components/live/useLive';
import { cx } from '@/lib/cx';
import { GameCard } from './GameCard';
import { applyTicker, type GameSummary } from './summary';

export function LiveGames({ games, topics, variant = 'grid', className, empty }: {
  games: GameSummary[];
  topics: string[];
  variant?: 'grid' | 'strip' | 'list';
  className?: string;
  empty?: React.ReactNode;
}) {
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
