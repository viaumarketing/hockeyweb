// Career milestones and big nights as a list: on a game page (with the time in the game), a player's
// page and the record book (with the date and a link to the game).
import Link from 'next/link';
import { Flame, Medal } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { formatDay } from '@/lib/dates';
import type { ShownMilestone } from '@/lib/site/milestones';

export function MilestoneList({ items, playerHref, gameHref, showPlayer = true, showGame = false }: {
  items: ShownMilestone[];
  playerHref: (id: number) => string;
  gameHref: (id: number) => string;
  showPlayer?: boolean;
  /** the date and a link to the game, instead of the time in the game */
  showGame?: boolean;
}) {
  return (
    <ul className="divide-y divide-slate-100">
      {items.map(m => (
        <li key={`${m.gameId}:${m.playerId}:${m.kind}:${m.stat}:${m.n}`} className="flex items-start gap-3 px-5 py-2.5 text-sm">
          {m.kind === 'night' ? <Flame className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden /> : <Medal className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />}
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-slate-900">{m.label}</span>
            {showPlayer && (
              <span className="flex items-center gap-1.5 text-slate-600">
                {m.team && <TeamLogo team={m.team} size={16} />}
                <Link href={playerHref(m.playerId)} className="hover:text-brand hover:underline">{m.player.name}</Link>
              </span>
            )}
          </span>
          <span className="shrink-0 text-xs text-slate-500">
            {showGame ? <Link href={gameHref(m.gameId)} className="hover:underline">{formatDay(m.date, 'medium')}</Link> : m.time}
          </span>
        </li>
      ))}
    </ul>
  );
}
