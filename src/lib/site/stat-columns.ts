// The columns of the stats tables (skaters, goalies, teams): labels, what each means, how it
// sorts and reads. Shared by the stats pages, the embeds and the API's CSV. Pure.
import { fixed, pct, plusMinus, toi } from '@/lib/hockey/format';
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

export const SKATER_COLUMNS: StatColumn<SkaterTotals>[] = [
  { key: 'gp', label: 'GP', title: 'Games played', value: r => r.gp },
  { key: 'g', label: 'G', title: 'Goals', value: r => r.g },
  { key: 'a', label: 'A', title: 'Assists', value: r => r.a },
  { key: 'pts', label: 'PTS', title: 'Points', value: r => r.pts },
  { key: 'pm', label: '+/-', title: 'Plus/minus', value: r => r.pm, text: r => plusMinus(r.pm), optional: rows => rows.some(r => r.pm !== 0) },
  { key: 'pim', label: 'PIM', title: 'Penalty minutes', value: r => r.pim },
  { key: 'ppg', label: 'PPG', title: 'Power-play goals', value: r => r.ppg },
  { key: 'ppp', label: 'PPP', title: 'Power-play points', value: r => r.ppp },
  { key: 'shg', label: 'SHG', title: 'Short-handed goals', value: r => r.shg },
  { key: 'gwg', label: 'GWG', title: 'Game-winning goals', value: r => r.gwg },
  { key: 'sog', label: 'SOG', title: 'Shots on goal', value: r => r.sog, optional: rows => rows.some(r => r.sog > 0) },
  { key: 'shPct', label: 'S%', title: 'Shooting percentage', value: r => n(r.shPct), text: r => (r.shPct == null ? '-' : (r.shPct * 100).toFixed(1)), optional: rows => rows.some(r => r.sog > 0) },
  { key: 'atoi', label: 'TOI/GP', title: 'Average time on ice', value: r => n(r.atoi), text: r => toi(r.atoi), optional: rows => rows.some(r => r.toi > 0) },
  { key: 'ptsPg', label: 'P/GP', title: 'Points per game', value: r => r.ptsPg, text: r => fixed(r.ptsPg, 2) },
];

export const GOALIE_COLUMNS: StatColumn<GoalieTotals>[] = [
  { key: 'gp', label: 'GP', title: 'Games played', value: r => r.gp },
  { key: 'w', label: 'W', title: 'Wins', value: r => r.w },
  { key: 'l', label: 'L', title: 'Losses', value: r => r.l },
  { key: 'otl', label: 'OTL', title: 'Overtime losses', value: r => r.otl },
  { key: 'sol', label: 'SOL', title: 'Shootout losses', value: r => r.sol, optional: rows => rows.some(r => r.sol > 0) },
  { key: 'min', label: 'MIN', title: 'Minutes played', value: r => r.min },
  { key: 'sa', label: 'SA', title: 'Shots against', value: r => r.sa },
  { key: 'ga', label: 'GA', title: 'Goals against', value: r => r.ga, lowFirst: true },
  { key: 'sv', label: 'SV', title: 'Saves', value: r => r.sv },
  { key: 'svPct', label: 'SV%', title: 'Save percentage', value: r => n(r.svPct), text: r => pct(r.svPct) },
  { key: 'gaa', label: 'GAA', title: 'Goals-against average', value: r => n(r.gaa), text: r => fixed(r.gaa, 2), lowFirst: true },
  { key: 'so', label: 'SO', title: 'Shutouts', value: r => r.so },
];

const pctText = (v: number | null) => (v == null ? '-' : (v * 100).toFixed(1));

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

/** The columns worth showing for these rows. */
export function visibleColumns<R>(cols: StatColumn<R>[], rows: R[]): StatColumn<R>[] {
  return cols.filter(c => !c.optional || c.optional(rows));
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
