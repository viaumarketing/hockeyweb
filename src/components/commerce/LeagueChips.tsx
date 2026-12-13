// The leagues a package covers, as small chips with their marks.
import Link from 'next/link';
import { Globe2 } from 'lucide-react';
import { LeagueMark } from '@/components/league/LeagueMark';
import type { LeagueLite } from '@/lib/commerce/catalog';
import { cx } from '@/lib/cx';

export function LeagueChips({ leagues, allLeagues = false, max = 6, focusId, link = false, className }: {
  leagues: LeagueLite[];
  allLeagues?: boolean;
  /** at most this many chips, then "+3 more" */
  max?: number;
  /** the league the visitor came from: shown first, highlighted */
  focusId?: number | null;
  link?: boolean;
  className?: string;
}) {
  const list = [...leagues].sort((a, b) => Number(b.id === focusId) - Number(a.id === focusId));
  const shown = list.slice(0, max);
  const more = list.length - shown.length;
  return (
    <ul className={cx('flex flex-wrap gap-1.5', className)}>
      {allLeagues && (
        <li className="inline-flex items-center gap-1.5 rounded-full bg-brand px-2.5 py-1 text-xs font-semibold text-brand-contrast">
          <Globe2 className="size-3.5" aria-hidden /> Every league, new ones included
        </li>
      )}
      {shown.map(l => {
        const chip = (
          <>
            <LeagueMark league={l} size={18} className="!rounded-md !ring-0" />
            <span className="max-w-40 truncate">{l.shortName || l.name}</span>
          </>
        );
        const cls = cx(
          'inline-flex items-center gap-1.5 rounded-full py-0.5 pl-0.5 pr-2.5 text-xs font-semibold ring-1 ring-inset',
          l.id === focusId ? 'bg-accent-soft text-slate-900 ring-accent/40' : 'bg-white text-slate-700 ring-slate-200',
        );
        return (
          <li key={l.id}>
            {link ? <Link href={`/${l.slug}`} className={cx(cls, 'hover:ring-slate-300')}>{chip}</Link> : <span className={cls}>{chip}</span>}
          </li>
        );
      })}
      {more > 0 && <li className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">+{more} more</li>}
    </ul>
  );
}
