// Officials' pay, the rules (no database here): the league's fees by role and game type
// (settings.officiating), what one game pays an official (a fee set on the game's crew, else the
// league's, plus expenses), which games pay (played ones: not cancelled, not postponed, not still to
// come), the report for a date range and the rows of the payroll spreadsheet. Money is in cents.
import type { LeagueSettings } from '@/db/schema/types';
import { addDays, formatDay, isIsoDay, MONTHS, MONTHS_LONG } from '@/lib/dates';
import { CURRENCIES, parseMoney } from '@/lib/money';
import { OFFICIAL_ROLES, roleName } from '@/lib/office/crews';

export const GAME_TYPES = ['regular', 'playoff', 'exhibition'] as const;
export type GameType = (typeof GAME_TYPES)[number];
export const GAME_TYPE_LABEL: Record<GameType, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };
export const gameTypeName = (t: string): string => GAME_TYPE_LABEL[t as GameType] ?? t;

/** A fee or expenses: at most $10,000 for one game. */
export const MAX_AMOUNT = 1_000_000;

export interface RoleFees {
  regular: number | null;
  playoff: number | null;
  exhibition: number | null;
}

export interface Officiating {
  /** lowercase: cad, usd... */
  currency: string;
  /** by role: what a game pays, by game type. null: not set (a playoff or exhibition fee not set is the regular one) */
  fees: Record<string, RoleFees>;
}

const ROLE_KEY = /^[a-z][a-z0-9_-]{0,30}$/;

const amount = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= MAX_AMOUNT ? n : null;
};

const isCurrency = (c: string) => (CURRENCIES as readonly string[]).includes(c);

/** The league's officiating settings with the gaps filled: a currency, and the fees it set. */
export function resolveOfficiating(s: LeagueSettings | null | undefined, fallbackCurrency = 'cad'): Officiating {
  const raw = s?.officiating;
  const cur = String(raw?.currency ?? '').toLowerCase();
  const fees: Record<string, RoleFees> = {};
  for (const [role, f] of Object.entries(raw?.fees ?? {})) {
    if (!ROLE_KEY.test(role) || !f || typeof f !== 'object') continue;
    fees[role] = { regular: amount(f.regular), playoff: amount(f.playoff), exhibition: amount(f.exhibition) };
  }
  const fallback = String(fallbackCurrency || '').toLowerCase();
  return { currency: isCurrency(cur) ? cur : isCurrency(fallback) ? fallback : 'cad', fees };
}

/** What is stored in settings.officiating: only the fees that are set. */
export function officiatingSettings(o: Officiating): NonNullable<LeagueSettings['officiating']> {
  const fees: Record<string, { regular?: number; playoff?: number; exhibition?: number }> = {};
  for (const [role, f] of Object.entries(o.fees)) {
    const set = Object.fromEntries(GAME_TYPES.flatMap(t => (f[t] == null ? [] : [[t, f[t]]])));
    if (Object.keys(set).length) fees[role] = set;
  }
  return { currency: o.currency, fees };
}

/** referee and linesman first, then any other role the league's data has, in name order. */
export function rolesInUse(...lists: (Iterable<string | null | undefined>)[]): string[] {
  const more = new Set<string>();
  for (const list of lists) for (const r of list) if (r && ROLE_KEY.test(r) && !(OFFICIAL_ROLES as readonly string[]).includes(r)) more.add(r);
  return [...OFFICIAL_ROLES, ...[...more].sort()];
}

/**
 * The fees typed on the Pay tab (fee_<role>_<type>: "75", "$62.50", empty: not set) and the currency.
 * An error names the field to fix.
 */
export function readFees(form: Record<string, unknown>, roles: string[]): { ok: true; value: Officiating } | { ok: false; error: string; field: string } {
  const currency = String(form.currency ?? '').toLowerCase();
  if (!isCurrency(currency)) return { ok: false, error: 'Pick the currency the league pays in.', field: 'currency' };
  const fees: Record<string, RoleFees> = {};
  for (const role of roles) {
    if (!ROLE_KEY.test(role)) continue;
    const f: RoleFees = { regular: null, playoff: null, exhibition: null };
    for (const t of GAME_TYPES) {
      const field = `fee_${role}_${t}`;
      const typed = String(form[field] ?? '').trim();
      if (!typed) continue;
      const cents = parseMoney(typed);
      if (cents == null || !/\d/.test(typed)) return { ok: false, error: 'Enter an amount like 75 or 62.50, or leave it empty.', field };
      if (cents > MAX_AMOUNT) return { ok: false, error: 'A fee is at most 10,000 for one game.', field };
      f[t] = cents;
    }
    fees[role] = f;
  }
  return { ok: true, value: { currency, fees } };
}

/** The league's fee for a role and game type (a playoff or exhibition fee not set is the regular one). null: none set. */
export function leagueFee(o: Officiating, role: string, gameType: string): number | null {
  const f = o.fees[role];
  if (!f) return null;
  const t: GameType = (GAME_TYPES as readonly string[]).includes(gameType) ? (gameType as GameType) : 'regular';
  return f[t] ?? (t === 'regular' ? null : f.regular);
}

export interface Pay {
  fee: number;
  expenses: number;
  total: number;
  /** game: set on the game's crew | league: the league's fee | none: no fee anywhere (pays 0) */
  source: 'game' | 'league' | 'none';
}

/** What one game pays one official: the fee set on the crew, else the league's; plus expenses. */
export function payFor(a: { role: string; gameType: string; fee: number | null; expenses: number | null }, o: Officiating): Pay {
  const lf = leagueFee(o, a.role, a.gameType);
  const fee = a.fee ?? lf ?? 0;
  const expenses = Math.max(0, a.expenses ?? 0);
  return { fee, expenses, total: fee + expenses, source: a.fee != null ? 'game' : lf != null ? 'league' : 'none' };
}

/**
 * Does a game pay its crew? worked: played (final or live, or its day has passed); coming: still to be
 * played; off: cancelled, postponed, or a playoff game the series didn't need.
 */
export type PayState = 'worked' | 'coming' | 'off';

export function payState(g: { status: string; date: string; autoCancelled?: boolean | null }, today: string): PayState {
  if (g.autoCancelled || g.status === 'cancelled' || g.status === 'postponed') return 'off';
  if (g.status === 'final' || g.status === 'live') return 'worked';
  return g.date < today ? 'worked' : 'coming';
}

/** One official on one game's crew, with the game. */
export interface PayRow {
  gameId: number;
  officialId: number;
  role: string;
  date: string;
  time: string | null;
  gameType: string;
  status: string;
  autoCancelled: boolean;
  fee: number | null;
  expenses: number | null;
  paidAt: Date | null;
}

export interface PayLine<R extends PayRow = PayRow> {
  row: R;
  state: PayState;
  pay: Pay;
}

export interface PayTotals {
  /** games worked */
  games: number;
  fees: number;
  expenses: number;
  total: number;
  paid: number;
  unpaid: number;
  paidGames: number;
  unpaidGames: number;
  /** games worked with no fee set anywhere */
  noFee: number;
  /** games of these dates still to come (not counted) */
  coming: number;
}

export interface OfficialPay<R extends PayRow = PayRow> extends PayTotals {
  officialId: number;
  /** every game of the official in the rows, in date order (cancelled and to come included) */
  lines: PayLine<R>[];
}

export interface PayReport<R extends PayRow = PayRow> {
  /** in the order the officials first appear in the rows */
  officials: OfficialPay<R>[];
  totals: PayTotals;
}

const zero = (): PayTotals => ({ games: 0, fees: 0, expenses: 0, total: 0, paid: 0, unpaid: 0, paidGames: 0, unpaidGames: 0, noFee: 0, coming: 0 });

function add(t: PayTotals, line: PayLine): void {
  if (line.state === 'coming') t.coming++;
  if (line.state !== 'worked') return;
  t.games++;
  t.fees += line.pay.fee;
  t.expenses += line.pay.expenses;
  t.total += line.pay.total;
  if (line.pay.source === 'none') t.noFee++;
  if (line.row.paidAt) {
    t.paid += line.pay.total;
    t.paidGames++;
  } else {
    t.unpaid += line.pay.total;
    t.unpaidGames++;
  }
}

const byWhen = (a: PayRow, b: PayRow) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.gameId - b.gameId;

/** Each official's games, fees, expenses, paid and unpaid. Only games worked count. */
export function payReport<R extends PayRow>(rows: R[], o: Officiating, today: string): PayReport<R> {
  const by = new Map<number, OfficialPay<R>>();
  const totals = zero();
  for (const row of [...rows].sort(byWhen)) {
    const line: PayLine<R> = { row, state: payState(row, today), pay: payFor(row, o) };
    let p = by.get(row.officialId);
    if (!p) by.set(row.officialId, (p = { officialId: row.officialId, lines: [], ...zero() }));
    p.lines.push(line);
    add(p, line);
    add(totals, line);
  }
  // first appearance in the rows as given, not in date order
  const order = [...new Set(rows.map(r => r.officialId))];
  return { officials: order.map(id => by.get(id)!), totals };
}

/** The games to mark paid: worked and not paid yet (one official's, or everyone's). */
export function unpaidLines<R extends PayRow>(report: PayReport<R>, officialId?: number | null): PayLine<R>[] {
  return report.officials.filter(p => officialId == null || p.officialId === officialId)
    .flatMap(p => p.lines.filter(l => l.state === 'worked' && !l.row.paidAt));
}

// ---------------------------------------------------------------------------------------------
// The report's dates
// ---------------------------------------------------------------------------------------------

export const RANGE_KEYS = ['month', 'last-month', 'two-weeks', 'custom'] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];
export const RANGE_LABEL: Record<RangeKey, string> = { month: 'This month', 'last-month': 'Last month', 'two-weeks': 'Last two weeks', custom: 'Custom' };
/** a custom range is at most this long */
export const MAX_RANGE_DAYS = 400;

export interface PayRange {
  key: RangeKey;
  from: string;
  to: string;
}

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const monthEnd = (day: string) => addDays(monthStart(addDays(monthStart(day), 40)), -1);

/** The dates a report covers: this month, last month, the last two weeks (today included), or the dates picked. */
export function payRange(q: { range?: string | null; from?: string | null; to?: string | null }, today: string): PayRange {
  const key = (RANGE_KEYS as readonly string[]).includes(String(q.range)) ? (q.range as RangeKey) : 'month';
  if (key === 'custom' && isIsoDay(q.from) && isIsoDay(q.to)) {
    let [from, to] = [String(q.from), String(q.to)];
    if (from > to) [from, to] = [to, from];
    if (to > addDays(from, MAX_RANGE_DAYS - 1)) to = addDays(from, MAX_RANGE_DAYS - 1);
    return { key, from, to };
  }
  if (key === 'last-month') {
    const from = monthStart(addDays(monthStart(today), -1));
    return { key, from, to: monthEnd(from) };
  }
  if (key === 'two-weeks') return { key, from: addDays(today, -13), to: today };
  return { key: 'month', from: monthStart(today), to: monthEnd(today) };
}

/** The range in a link's query: range=last-month, or range=custom&from=…&to=… */
export function rangeQuery(r: PayRange): string {
  const q = new URLSearchParams({ range: r.key });
  if (r.key === 'custom') {
    q.set('from', r.from);
    q.set('to', r.to);
  }
  return q.toString();
}

/** "December 2026", "Dec 1–14, 2026", "Nov 23 – Dec 6, 2026", "Dec 15, 2026 – Jan 4, 2027" */
export function rangeLabel(from: string, to: string): string {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  if (from === to) return formatDay(from, 'medium');
  if (fy === ty && fm === tm && fd === 1 && to === monthEnd(from)) return `${MONTHS_LONG[fm - 1]} ${fy}`;
  if (fy === ty && fm === tm) return `${MONTHS[fm - 1]} ${fd}–${td}, ${fy}`;
  if (fy === ty) return `${MONTHS[fm - 1]} ${fd} – ${MONTHS[tm - 1]} ${td}, ${fy}`;
  return `${MONTHS[fm - 1]} ${fd}, ${fy} – ${MONTHS[tm - 1]} ${td}, ${ty}`;
}

// ---------------------------------------------------------------------------------------------
// The payroll spreadsheet
// ---------------------------------------------------------------------------------------------

/** 7500 → "75.00" (a spreadsheet reads it as a number) */
export const amountCell = (cents: number): string => (cents / 100).toFixed(2);

export interface PayPerson {
  name: string;
  number: string | null;
  email: string | null;
}

/**
 * The rows of the payroll CSV: one per official (officials), or one per game worked (games), for the
 * report's dates. Amounts in the league's currency, named in the headers.
 */
export function payCsv<R extends PayRow>(
  report: PayReport<R>, people: Map<number, PayPerson>, currency: string, kind: 'officials' | 'games', game: (r: R) => string,
  paidOn: (at: Date) => string,
): { headers: string[]; rows: string[][] } {
  const cur = currency.toUpperCase();
  const person = (id: number) => people.get(id) ?? { name: `Official ${id}`, number: null, email: null };
  const sorted = [...report.officials].sort((a, b) => person(a.officialId).name.localeCompare(person(b.officialId).name));
  if (kind === 'officials') {
    return {
      headers: ['Official', 'Number', 'Email', 'Games', `Fees (${cur})`, `Expenses (${cur})`, `Total (${cur})`, `Paid (${cur})`, `Unpaid (${cur})`],
      rows: sorted.filter(p => p.games > 0).map(p => {
        const who = person(p.officialId);
        return [who.name, who.number ?? '', who.email ?? '', String(p.games), amountCell(p.fees), amountCell(p.expenses), amountCell(p.total), amountCell(p.paid), amountCell(p.unpaid)];
      }),
    };
  }
  return {
    headers: ['Official', 'Number', 'Date', 'Game', 'Game type', 'Role', `Fee (${cur})`, `Expenses (${cur})`, `Total (${cur})`, 'Paid on'],
    rows: sorted.flatMap(p => p.lines.filter(l => l.state === 'worked').map(l => {
      const who = person(p.officialId);
      return [who.name, who.number ?? '', l.row.date, game(l.row), gameTypeName(l.row.gameType), roleName(l.row.role), amountCell(l.pay.fee), amountCell(l.pay.expenses), amountCell(l.pay.total), l.row.paidAt ? paidOn(l.row.paidAt) : ''];
    })),
  };
}
