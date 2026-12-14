'use client';
// Games on now with video, as cards that keep their score and clock current as the scorekeeper
// enters goals (live updates for the league, or for every league's live games).
import Link from 'next/link';
import { useState } from 'react';
import { Lock, Play, Video } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { applyTicker, type GameSummary } from '@/components/hockey/summary';
import { GameClock } from '@/components/live/GameClock';
import { useLive } from '@/components/live/useLive';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';
import { safeColor } from '@/lib/text';

export interface BroadcastItem {
  /** href: the game's watch page */
  game: GameSummary;
  state: 'live' | 'pregame' | 'waiting';
  camera: string | null;
  locked: boolean;
}

function StateTag({ state }: { state: BroadcastItem['state'] }) {
  const t = useT();
  if (state === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded bg-live px-1.5 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wider text-white">
        <span aria-hidden className="size-1.5 animate-live rounded-full bg-white" /> {t('Live')}
      </span>
    );
  }
  return (
    <span className="rounded bg-white/15 px-1.5 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wider text-white/85">
      {state === 'pregame' ? t('Warm-up') : t('Waiting for video')}
    </span>
  );
}

export function LiveBroadcasts({ items, topics, single = false, className }: {
  items: BroadcastItem[];
  topics: string[];
  /** one card filling its column (beside the featured player) */
  single?: boolean;
  className?: string;
}) {
  const tr = useT();
  const [list, setList] = useState(items);
  const [seen, setSeen] = useState(items);
  if (seen !== items) {
    // the server sent a fresh list (a refresh after a game started or ended)
    setSeen(items);
    setList(items);
  }
  useLive(topics, (event, data) => {
    if (event !== 'game') return;
    setList(cur => cur.map(b => (b.game.id === data.id ? { ...b, game: applyTicker(b.game, data) } : b)));
  });
  if (!list.length) return null;
  return (
    <ul className={cx('grid grid-cols-1 gap-3', !single && 'sm:grid-cols-2 xl:grid-cols-3', className)}>
      {list.map(({ game: g, state, camera, locked }) => {
        const a = safeColor(g.away.primaryColor, '#334155');
        const h = safeColor(g.home.primaryColor, '#1e293b');
        const started = g.status === 'live' || g.status === 'final';
        return (
          <li key={g.id} className="min-w-0">
            <Link
              href={g.href}
              className="group relative block overflow-hidden rounded-xl ring-1 ring-white/10 transition hover:ring-white/35 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              style={{ background: `linear-gradient(115deg, ${a}cc 0%, #0b1220 45%, #0b1220 55%, ${h}cc 100%)` }}
            >
              <div className="flex items-center justify-between gap-2 px-4 pt-3">
                <StateTag state={state} />
                {g.leagueLabel && <span className="truncate text-[0.6875rem] font-bold uppercase tracking-wider text-white/60">{g.leagueLabel}</span>}
              </div>
              <div className="flex items-center gap-3 px-4 py-4">
                <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
                  <TeamLogo team={g.away} size={44} className="drop-shadow" />
                  <span className="max-w-full truncate text-sm font-semibold">{g.away.abbr || g.away.name}</span>
                </div>
                <div className="flex shrink-0 flex-col items-center">
                  {started ? (
                    <span className="score text-4xl text-white">{g.awayScore}<span className="mx-1.5 text-white/30">–</span>{g.homeScore}</span>
                  ) : (
                    <span className="font-display text-2xl font-bold uppercase text-white/80">{tr('vs')}</span>
                  )}
                  <GameClock clock={g} regulation={g.regulation} className="mt-1 text-xs font-semibold tabular-nums text-white/70" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
                  <TeamLogo team={g.home} size={44} className="drop-shadow" />
                  <span className="max-w-full truncate text-sm font-semibold">{g.home.abbr || g.home.name}</span>
                </div>
              </div>
              <div className="flex items-center gap-2 border-t border-white/10 bg-black/25 px-4 py-2.5 text-sm">
                <Video className="size-3.5 shrink-0 text-white/50" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-white/65">{camera ?? tr('League camera')}</span>
                <span className="inline-flex items-center gap-1 font-semibold text-white group-hover:text-accent-contrast">
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 group-hover:bg-accent">
                    {locked ? <Lock className="size-3.5" aria-hidden /> : <Play className="size-3.5 fill-current" aria-hidden />} {tr('Watch')}
                  </span>
                </span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
