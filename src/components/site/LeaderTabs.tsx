'use client';
// League leaders by category, one category at a time: the leader large with the number, then the
// next few. Without JavaScript the first category shows.
import Link from 'next/link';
import { useId, useState } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';
import type { PlayerLite, TeamLite } from '@/lib/hockey/queries';
import { mediaUrl } from '@/lib/storage-url';

export interface LeaderCategory {
  key: string;
  /** the tab: "Points", "GAA" */
  tab: string;
  /** what the number is: "points", "goals-against average" */
  unit: string;
  entries: { player: PlayerLite; team: TeamLite; value: string; href: string }[];
}

function Face({ player, team }: { player: PlayerLite; team: TeamLite }) {
  const photo = mediaUrl(player.photoKey);
  if (photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={photo} alt="" className="size-16 shrink-0 rounded-full bg-slate-100 object-cover" loading="lazy" />;
  }
  return (
    <span className="flex size-16 shrink-0 items-center justify-center rounded-full bg-slate-100">
      <TeamLogo team={team} size={40} />
    </span>
  );
}

export function LeaderTabs({ categories }: { categories: LeaderCategory[] }) {
  const list = categories.filter(c => c.entries.length > 0);
  const [active, setActive] = useState(list[0]?.key);
  const id = useId();
  const t = useT();
  if (!list.length) return null;
  return (
    <div>
      <div role="tablist" aria-label={t('Category')} className="no-scrollbar flex gap-1 overflow-x-auto border-b border-line px-3">
        {list.map(c => (
          <button
            key={c.key}
            type="button"
            role="tab"
            id={`${id}-${c.key}-tab`}
            aria-selected={active === c.key}
            aria-controls={`${id}-${c.key}`}
            onClick={() => setActive(c.key)}
            className={cx(
              'relative shrink-0 px-2.5 py-2.5 text-[0.8125rem] font-semibold transition-colors',
              active === c.key ? 'text-slate-900 after:absolute after:inset-x-1.5 after:-bottom-px after:h-[3px] after:bg-brand' : 'text-slate-500 hover:text-slate-900',
            )}
          >
            {c.tab}
          </button>
        ))}
      </div>
      {list.map(c => {
        const [first, ...rest] = c.entries;
        return (
          <div key={c.key} role="tabpanel" id={`${id}-${c.key}`} aria-labelledby={`${id}-${c.key}-tab`} hidden={active !== c.key} className="p-4">
            <Link href={first.href} className="group flex items-center gap-4">
              <Face player={first.player} team={first.team} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[1.0625rem] font-bold leading-tight text-slate-900 group-hover:underline">{first.player.name}</span>
                <span className="mt-1 flex items-center gap-1.5 text-sm text-slate-500"><TeamLogo team={first.team} size={16} />{first.team.city} {first.team.name}</span>
              </span>
              <span className="text-right">
                <span className="score block text-5xl text-slate-900">{first.value}</span>
                <span className="text-xs text-slate-500">{c.unit}</span>
              </span>
            </Link>
            {rest.length > 0 && (
              <ol start={2} className="mt-3 border-t border-line">
                {rest.map((e, i) => (
                  <li key={e.player.id} className="border-b border-line/70 last:border-0">
                    <Link href={e.href} className="group flex items-center gap-3 py-2 text-sm">
                      <span className="w-4 text-right text-slate-400 tabular-nums">{i + 2}</span>
                      <TeamLogo team={e.team} size={18} />
                      <span className="min-w-0 flex-1 truncate font-medium text-slate-800 group-hover:underline">{e.player.name}</span>
                      <span className="font-bold tabular-nums text-slate-900">{e.value}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
    </div>
  );
}
