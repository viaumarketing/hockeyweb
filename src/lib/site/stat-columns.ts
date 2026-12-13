// The columns of the stats tables (skaters, goalies, teams): labels, what each means, how it
// sorts and reads. Shared by the stats pages, the embeds and the API's CSV. Pure.
import { fixed, pct, plusMinus, toi } from '@/lib/hockey/format';
import { STATS, type StatKind } from '@/lib/hockey/stat-catalog';
import type { GoalieTotals, SkaterTotals, TeamTotals } from '@/lib/hockey/stats';

export type SortDir = 'asc' | 'desc';

export interface StatColumn<R> {
  key: string;
  label: string;
  title: string;
  value: (r: R) => number | string | null;
  text?: (r: R) => string;
  /** lower is better (sorts ascending first): goals-against average */
  lowFirst?: boolean;
  /** only when some row has a value worth showing */
  optional?: (rows: R[]) => boolean;
}

const n = (v: number | null | undefined) => (v == null ? null : v);
const pct1 = (v: number | null) => (v == null ? '-' : (v * 100).toFixed(1));

type Cell<R> = Omit<StatColumn<R>, 'key' | 'label' | 'title'>;

/** Columns from the stat catalog (labels, titles, order), with how each reads its value. */
function fromCatalog<R>(kind: StatKind, cells: Record<string, Cell<R>>): StatColumn<R>[] {
  return STATS[kind].map(d => {
    const c = cells[d.key];
    if (!c) throw new Error(`No column for the ${kind} stat "${d.key}"`);
    return { key: d.key, label: d.label, title: d.title, ...c };
  });
}

const any = <R,>(f: (r: R) => number) => (rows: R[]) => rows.some(r => f(r) > 0);

export const SKATER_COLUMNS: StatColumn<SkaterTotals>[] = fromCatalog<SkaterTotals>('skater', {
  gp: { value: r => r.gp },
  g: { value: r => r.g },
  a: { value: r => r.a },
  pts: { value: r => r.pts },
  pm: { value: r => r.pm, text: r => plusMinus(r.pm), optional: rows => rows.some(r => r.pm !== 0) },
  pim: { value: r => r.pim },
  pimPg: { value: r => r.pimPg, text: r => fixed(r.pimPg, 2), lowFirst: true },
  pen: { value: r => r.pen },
  maj: { value: r => r.maj },
  mis: { value: r => r.mis },
  evg: { value: r => r.evg },
  evp: { value: r => r.evp },
  ppg: { value: r => r.ppg },
  ppa: { value: r => r.ppa },
  ppp: { value: r => r.ppp },
  shg: { value: r => r.shg },
  sha: { value: r => r.sha },
  shp: { value: r => r.shp },
  gwg: { value: r => r.gwg },
  otg: { value: r => r.otg },
  eng: { value: r => r.eng },
  a1: { value: r => r.a1 },
  a2: { value: r => r.a2 },
  hat: { value: r => r.hat },
  mpg: { value: r => r.mpg },
  sog: { value: r => r.sog, optional: any(r => r.sog) },
  shPct: { value: r => n(r.shPct), text: r => pct1(r.shPct), optional: any(r => r.sog) },
  atoi: { value: r => n(r.atoi), text: r => toi(r.atoi), optional: any(r => r.toi) },
  hits: { value: r => r.hits, optional: any(r => r.hits) },
  blk: { value: r => r.blk, optional: any(r => r.blk) },
  fow: { value: r => r.fow, optional: any(r => r.fow + r.fol) },
  fol: { value: r => r.fol, optional: any(r => r.fow + r.fol) },
  foPct: { value: r => n(r.foPct), text: r => pct1(r.foPct), optional: any(r => r.fow + r.fol) },
  tk: { value: r => r.tk, optional: any(r => r.tk) },
  gv: { value: r => r.gv, lowFirst: true, optional: any(r => r.gv) },
  soAtt: { value: r => r.soAtt, optional: any(r => r.soAtt) },
  soG: { value: r => r.soG, optional: any(r => r.soAtt) },
  soPct: { value: r => n(r.soPct), text: r => pct1(r.soPct), optional: any(r => r.soAtt) },
  ptsPg: { value: r => r.ptsPg, text: r => fixed(r.ptsPg, 2) },
  gPg: { value: r => r.gPg, text: r => fixed(r.gPg, 2) },
});

export const GOALIE_COLUMNS: StatColumn<GoalieTotals>[] = fromCatalog<GoalieTotals>('goalie', {
  gp: { value: r => r.gp },
  gs: { value: r => r.gs },
  w: { value: r => r.w },
  l: { value: r => r.l },
  otl: { value: r => r.otl },
  sol: { value: r => r.sol, optional: any(r => r.sol) },
  min: { value: r => r.min },
  sa: { value: r => r.sa },
  ga: { value: r => r.ga, lowFirst: true },
  sv: { value: r => r.sv },
  svPct: { value: r => n(r.svPct), text: r => pct(r.svPct) },
  gaa: { value: r => n(r.gaa), text: r => fixed(r.gaa, 2), lowFirst: true },
  so: { value: r => r.so },
  soSa: { value: r => r.soSa, optional: any(r => r.soSa) },
  soGa: { value: r => r.soGa, lowFirst: true, optional: any(r => r.soSa) },
  soSvPct: { value: r => n(r.soSvPct), text: r => pct(r.soSvPct), optional: any(r => r.soSa) },
  a: { value: r => r.a },
  pim: { value: r => r.pim },
});

/** The columns of the stats a league shows (its settings' keys); every column without them. */
export function shownColumns<R>(cols: StatColumn<R>[], shown?: readonly string[] | null): StatColumn<R>[] {
  if (!shown) return cols;
  const on = new Set(shown);
  return cols.filter(c => on.has(c.key));
}

const pctText = pct1;

export const TEAM_COLUMNS: StatColumn<TeamTotals>[] = [
  { key: 'gp', label: 'GP', title: 'Games played', value: r => r.gp },
  { key: 'gf', label: 'GF', title: 'Goals for', value: r => r.gf },
  { key: 'ga', label: 'GA', title: 'Goals against', value: r => r.ga, lowFirst: true },
  { key: 'gfpg', label: 'GF/GP', title: 'Goals for per game', value: r => r.gfpg, text: r => fixed(r.gfpg, 2) },
  { key: 'gapg', label: 'GA/GP', title: 'Goals against per game', value: r => r.gapg, text: r => fixed(r.gapg, 2), lowFirst: true },
  { key: 'sfpg', label: 'SF/GP', title: 'Shots for per game', value: r => r.sfpg, text: r => fixed(r.sfpg, 1), optional: rows => rows.some(r => r.sf > 0) },
  { key: 'sapg', label: 'SA/GP', title: 'Shots against per game', value: r => r.sapg, text: r => fixed(r.sapg, 1), lowFirst: true, optional: rows => rows.some(r => r.sa > 0) },
  { key: 'ppg', label: 'PPG', title: 'Power-play goals', value: r => r.ppg },
  { key: 'ppo', label: 'PPO', title: 'Power-play opportunities', value: r => r.ppo },
  { key: 'ppPct', label: 'PP%', title: 'Power-play percentage', value: r => n(r.ppPct), text: r => pctText(r.ppPct) },
  { key: 'pkPct', label: 'PK%', title: 'Penalty-kill percentage', value: r => n(r.pkPct), text: r => pctText(r.pkPct) },
  { key: 'shg', label: 'SHG', title: 'Short-handed goals', value: r => r.shg },
  { key: 'pimpg', label: 'PIM/GP', title: 'Penalty minutes per game', value: r => r.pimpg, text: r => fixed(r.pimpg, 1), lowFirst: true },
];

/** The columns worth showing for these rows: of the stats a league shows (`shown`), those with something to show. */
export function visibleColumns<R>(cols: StatColumn<R>[], rows: R[], shown?: readonly string[] | null): StatColumn<R>[] {
  return shownColumns(cols, shown).filter(c => !c.optional || c.optional(rows));
}

export function cellText<R>(c: StatColumn<R>, r: R): string {
  if (c.text) return c.text(r);
  const v = c.value(r);
  return v == null ? '-' : String(v);
}

/** The direction a column sorts in when first clicked. */
export const firstDir = <R>(c: StatColumn<R>): SortDir => (c.lowFirst ? 'asc' : 'desc');

/**
 * Rows sorted by a column (empty values last, whichever the direction); rows that tie keep the
 * order `tiebreak` gives them. An unknown key leaves the default order.
 */
export function sortRows<R>(rows: R[], cols: StatColumn<R>[], key: string | null | undefined, dir: SortDir | null | undefined, tiebreak: (a: R, b: R) => number): R[] {
  const base = [...rows].sort(tiebreak);
  const col = cols.find(c => c.key === key);
  if (!col) return base;
  const d = (dir ?? firstDir(col)) === 'asc' ? 1 : -1;
  return base
    .map((r, i) => ({ r, i, v: col.value(r) }))
    .sort((a, b) => {
      if (a.v == null && b.v == null) return a.i - b.i;
      if (a.v == null) return 1;
      if (b.v == null) return -1;
      const c = typeof a.v === 'string' || typeof b.v === 'string' ? String(a.v).localeCompare(String(b.v)) : (a.v as number) - (b.v as number);
      return d * c || a.i - b.i;
    })
    .map(x => x.r);
}

/**
 * A CSV line: quoted where needed. Text that a spreadsheet would run as a formula (=, +, -, @)
 * gets a leading apostrophe; numbers are written as they are.
 */
export function csvLine(values: (string | number | null | undefined)[]): string {
  return values.map(v => {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',');
}
