// Sorting a table's rows by one column's values, for SortableTable (in the browser). Pure.

export type SortValue = number | string | null | undefined;
export type Dir = 'asc' | 'desc';

/**
 * Rows in the order of their values at `col`: numbers by size, text alphabetically (accents and
 * case aside). Empty values go last whichever the direction; equal values keep their order.
 */
export function sortByColumn<R extends { values: SortValue[] }>(rows: R[], col: number, dir: Dir): R[] {
  const d = dir === 'asc' ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: r.values[col] }))
    .sort((a, b) => {
      const ea = a.v == null || a.v === '';
      const eb = b.v == null || b.v === '';
      if (ea || eb) return ea && eb ? a.i - b.i : ea ? 1 : -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number'
        ? a.v - b.v
        : String(a.v).localeCompare(String(b.v), undefined, { sensitivity: 'base', numeric: true });
      return d * c || a.i - b.i;
    })
    .map(x => x.r);
}

/** What a heading click does: first click sorts (numbers biggest first), the second turns it round, the third goes back to the page's order. */
export function nextSort(current: { col: number; dir: Dir } | null, col: number, firstDir: Dir): { col: number; dir: Dir } | null {
  if (!current || current.col !== col) return { col, dir: firstDir };
  if (current.dir === firstDir) return { col, dir: firstDir === 'asc' ? 'desc' : 'asc' };
  return null;
}

/** A height to sort by, in centimetres: 6'1", 6-1, 185 cm, 1.85 m. */
export function heightValue(h: string | null | undefined): number | null {
  const s = String(h ?? '').trim().toLowerCase();
  if (!s) return null;
  const ft = /^(\d)\s*(?:'|ft|-|\s)\s*(\d{1,2})?\s*(?:"|in|'')?$/.exec(s);
  if (ft) return Math.round((Number(ft[1]) * 12 + Number(ft[2] || 0)) * 2.54);
  const cm = /^(\d{3})\s*(?:cm)?$/.exec(s);
  if (cm) return Number(cm[1]);
  const m = /^([12][.,]\d{1,2})\s*m$/.exec(s);
  if (m) return Math.round(Number(m[1].replace(',', '.')) * 100);
  return null;
}
