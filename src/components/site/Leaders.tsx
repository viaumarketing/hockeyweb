// League or team leaders: the top few in each category, with the leader shown larger.
import Link from 'next/link';
import { Avatar } from '@/components/ui/Avatar';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import type { PlayerLite, TeamLite } from '@/lib/hockey/queries';

export interface LeaderEntry {
  player: PlayerLite;
  team: TeamLite;
  value: string;
}

export function LeaderList({ title, entries, playerHref, className }: {
  title: string;
  entries: LeaderEntry[];
  playerHref: (id: number) => string;
  className?: string;
}) {
  if (!entries.length) return null;
  const [first, ...rest] = entries;
  return (
    <div className={cx('min-w-0', className)}>
      <h3 className="eyebrow mb-2">{title}</h3>
      <Link href={playerHref(first.player.id)} className="group flex items-center gap-3 rounded-lg bg-slate-50 p-2.5">
        <Avatar name={first.player.name} photoKey={first.player.photoKey} size={44} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-slate-900 group-hover:underline">{first.player.name}</p>
          <p className="flex items-center gap-1.5 text-xs text-slate-500"><TeamLogo team={first.team} size={14} />{first.team.abbr}</p>
        </div>
        <span className="score text-3xl text-slate-900">{first.value}</span>
      </Link>
      {rest.length > 0 && (
        <ol className="mt-1 divide-y divide-slate-100 text-sm" start={2}>
          {rest.map((e, i) => (
            <li key={e.player.id}>
              <Link href={playerHref(e.player.id)} className="group flex items-center gap-2.5 px-2.5 py-1.5">
                <span className="w-4 text-xs text-slate-400 tabular-nums">{i + 2}</span>
                <TeamLogo team={e.team} size={16} />
                <span className="min-w-0 flex-1 truncate text-slate-700 group-hover:underline">{e.player.short}</span>
                <span className="font-semibold tabular-nums text-slate-900">{e.value}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
