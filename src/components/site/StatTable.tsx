// A stats table (skaters, goalies, teams) from the shared column list: a sticky first column, and
// sortable headings when the page passes `sort` (links) or `clientSort` (sorted in the browser).
import type { ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { num, type Translator } from '@/lib/i18n';
import { statLabel } from '@/lib/i18n/hockey';
import { siteText } from '@/lib/site/language';
import { cellText, firstDir, type SortDir, type StatColumn } from '@/lib/site/stat-columns';
import type { SortValue } from '@/lib/site/table-sort';
import { SortableTable, type SortColumn, type SortRow } from './SortableTable';
import { SortHeader } from './SortHeader';

export interface LeadColumn<R> {
  label: string;
  className?: string;
  cell: (r: R) => ReactNode;
  /** with clientSort: the value the column sorts by (no value: it doesn't sort) */
  sortValue?: (r: R) => SortValue;
}

export async function StatTable<R>({ rows, columns: given, rowKey, first, extra = [], sort, clientSort, caption, rankFrom, highlight, t: givenT }: {
  rows: R[];
  columns: StatColumn<R>[];
  rowKey: (r: R) => string | number;
  /** the sticky first column (the player or team) */
  first: LeadColumn<R>;
  /** plain columns after the first (team, position) */
  extra?: LeadColumn<R>[];
  sort?: { key: string | null; dir: SortDir; link: (key: string, dir: SortDir) => string };
  /** sort in the browser when a heading is clicked, for short tables on one page (not with sort or rankFrom) */
  clientSort?: boolean;
  caption: string;
  /** number the rows, starting here (for paged tables) */
  rankFrom?: number;
  highlight?: (r: R) => boolean;
  t?: Translator;
}) {
  // the column list is shared with the API's CSV (English): headings, titles and numbers in the page's language here
  const t = await siteText(givenT);
  const columns = given.map(c => ({ ...c, label: statLabel(t, c.label), title: t(c.title) }));
  const cell = (c: StatColumn<R>, r: R) => num(t.locale, cellText(c, r));
  if (clientSort && !sort) {
    const cols: SortColumn[] = [
      { key: '_first', label: first.label, title: first.label, num: false, sticky: true, className: first.className, sortable: !!first.sortValue },
      ...extra.map((c, i) => ({ key: `_x${i}`, label: c.label, title: c.label, num: false, className: c.className, sortable: !!c.sortValue })),
      ...columns.map(c => ({ key: c.key, label: c.label, title: c.title, lowFirst: c.lowFirst })),
    ];
    const list: SortRow[] = rows.map(r => ({
      key: rowKey(r),
      className: highlight?.(r) ? '[&>td]:bg-brand-soft' : undefined,
      cells: [
        <span key="first" className="flex items-center">{first.cell(r)}</span>,
        ...extra.map((c, i) => <span key={i}>{c.cell(r)}</span>),
        ...columns.map(c => cell(c, r)),
      ],
      values: [first.sortValue?.(r) ?? null, ...extra.map(c => c.sortValue?.(r) ?? null), ...columns.map(c => c.value(r))],
    }));
    return <SortableTable columns={cols} rows={list} caption={caption} />;
  }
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
                <td key={c.key} className={cx('num', sort?.key === c.key && 'font-bold text-slate-900')}>{cell(c, r)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
