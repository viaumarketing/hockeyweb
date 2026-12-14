'use client';
// A table that sorts in the browser when a heading is clicked. The page renders every cell and
// gives the value each one sorts by, so any table (rosters, stats, standings) can use it: click a
// heading to sort, again to turn the order round, a third time to go back to the page's order.
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';
import { nextSort, sortByColumn, type Dir, type SortValue } from '@/lib/site/table-sort';

export interface SortColumn {
  key: string;
  label: ReactNode;
  /** what the heading stands for: its tooltip, and "Sort by …" for screen readers */
  title?: string;
  /** a number column: right-aligned, sorts biggest first (unless lowFirst) */
  num?: boolean;
  /** sorts smallest first on the first click: goals-against average */
  lowFirst?: boolean;
  /** false: a heading that doesn't sort */
  sortable?: boolean;
  /** the first column, which stays in view when the table scrolls sideways */
  sticky?: boolean;
  /** classes for the column's heading and cells */
  className?: string;
}

export interface SortRow {
  key: string | number;
  cells: ReactNode[];
  /** one value per column to sort by (empty values go last) */
  values: SortValue[];
  className?: string;
}

export function SortableTable({ columns, rows, caption, className }: {
  columns: SortColumn[];
  rows: SortRow[];
  caption: string;
  className?: string;
}) {
  const [sort, setSort] = useState<{ col: number; dir: Dir } | null>(null);
  const t = useT();
  const shown = sort ? sortByColumn(rows, sort.col, sort.dir) : rows;
  return (
    <div className={cx('overflow-x-auto', className)}>
      <table className="data-table">
        <caption className="sr-only">{sort ? t('{caption}, sorted by {column}', { caption, column: columns[sort.col].title || String(columns[sort.col].key) }) : caption}</caption>
        <thead>
          <tr>
            {columns.map((c, i) => {
              const active = sort?.col === i;
              const num = c.num ?? true;
              const cls = cx(num && 'num', c.sticky && 'sticky-col !pl-4', c.className);
              if (c.sortable === false) return <th key={c.key} scope="col" className={cls} title={c.title}>{c.label}</th>;
              const first: Dir = num && !c.lowFirst ? 'desc' : 'asc';
              return (
                <th key={c.key} scope="col" className={cls} aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  <button
                    type="button"
                    onClick={() => setSort(s => nextSort(s, i, first))}
                    title={c.title ? t('Sort by {column}', { column: c.title.toLowerCase() }) : undefined}
                    className={cx('inline-flex items-center gap-0.5 uppercase tracking-wider hover:text-slate-900', active && 'text-slate-900')}
                  >
                    {c.label}
                    {active && (sort!.dir === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map(r => (
            <tr key={r.key} className={r.className}>
              {r.cells.map((cell, i) => {
                const c = columns[i];
                return (
                  <td key={c?.key ?? i} className={cx((c?.num ?? true) && 'num', c?.sticky && 'sticky-col !pl-4', c?.className, sort?.col === i && c?.num !== false && 'font-semibold text-slate-900')}>
                    {cell}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
