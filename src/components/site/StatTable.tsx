// A stats table (skaters, goalies, teams) from the shared column list: a sticky first column, and
// sortable headings when the page passes `sort`.
import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { cellText, firstDir, type SortDir, type StatColumn } from '@/lib/site/stat-columns';
import { SortHeader } from './SortHeader';

export interface LeadColumn<R> {
  label: string;
  className?: string;
  cell: (r: R) => ReactNode;
}

export function StatTable<R>({ rows, columns, rowKey, first, extra = [], sort, caption, rankFrom, highlight }: {
  rows: R[];
  columns: StatColumn<R>[];
  rowKey: (r: R) => string | number;
  /** the sticky first column (the player or team) */
  first: LeadColumn<R>;
  /** plain columns after the first (team, position) */
  extra?: LeadColumn<R>[];
  sort?: { key: string | null; dir: SortDir; link: (key: string, dir: SortDir) => string };
  caption: string;
  /** number the rows, starting here (for paged tables) */
  rankFrom?: number;
  highlight?: (r: R) => boolean;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" className={cx('sticky-col !pl-4', first.className)}>
              {rankFrom != null && <span className="inline-block w-7">#</span>}
              {first.label}
            </th>
            {extra.map(c => <th key={c.label} scope="col" className={c.className}>{c.label}</th>)}
            {columns.map(c => {
              if (!sort) return <th key={c.key} scope="col" className="num" title={c.title}>{c.label}</th>;
              const active = sort.key === c.key;
              const dir: SortDir = active ? (sort.dir === 'asc' ? 'desc' : 'asc') : firstDir(c);
              return <SortHeader key={c.key} label={c.label} title={c.title} href={sort.link(c.key, dir)} active={active} dir={sort.dir} />;
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r)} className={highlight?.(r) ? '[&>td]:bg-brand-soft' : undefined}>
              <td className={cx('sticky-col !pl-4', first.className)}>
                <span className="flex items-center">
                  {rankFrom != null && <span className="w-7 shrink-0 text-xs tabular-nums text-slate-400">{rankFrom + i}</span>}
                  {first.cell(r)}
                </span>
              </td>
              {extra.map(c => <td key={c.label} className={c.className}>{c.cell(r)}</td>)}
              {columns.map(c => (
                <td key={c.key} className={cx('num', sort?.key === c.key && 'font-bold text-slate-900')}>{cellText(c, r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
