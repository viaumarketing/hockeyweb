import Link from 'next/link';
import { cx } from '@/lib/cx';

export interface TabItem {
  href: string;
  label: string;
  active?: boolean;
  count?: number;
}

/** Tabs that are links (each tab is its own address, so it can be shared and bookmarked). */
export function TabLinks({ items, className }: { items: TabItem[]; className?: string }) {
  return (
    <nav className={cx('no-scrollbar -mx-1 flex gap-1 overflow-x-auto border-b border-slate-200 px-1', className)}>
      {items.map(t => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? 'page' : undefined}
          className={cx(
            '-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-semibold transition-colors',
            t.active ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800',
          )}
        >
          {t.label}
          {t.count != null && <span className="rounded-full bg-slate-100 px-1.5 text-xs text-slate-600">{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** A row of pill links (filters: season, game type). */
export function PillLinks({ items, className }: { items: TabItem[]; className?: string }) {
  return (
    <div className={cx('flex flex-wrap gap-1.5', className)}>
      {items.map(t => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? 'page' : undefined}
          className={cx(
            'rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset transition-colors',
            t.active ? 'bg-brand text-brand-contrast ring-brand' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50 hover:text-slate-900',
          )}
        >
          {t.label}
        </Link>
      ))}
    </div>
  );
}
