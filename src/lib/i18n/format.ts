// Dates, times and ordinals on the public site, in its language. In English each one gives exactly
// what src/lib/dates.ts and src/lib/text.ts give, so English pages don't change; in French they
// follow Quebec usage ("sam. 12 déc.", "19 h 30", "1re").
import * as D from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { periodName as enStarPeriod, type StarPeriod } from '@/lib/people/star-rules';
import { ordinal as enOrdinal } from '@/lib/text';
import { formatDay as intlDay, formatTime as intlTime, intlLocale, type Locale } from './index';

export type DayStyle = 'short' | 'medium' | 'long' | 'day' | 'numeric';

const FR_DAY: Record<Exclude<DayStyle, 'numeric'>, Intl.DateTimeFormatOptions> = {
  short: { weekday: 'short', month: 'short', day: 'numeric' }, // sam. 12 déc.
  medium: { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }, // sam. 12 déc. 2026
  long: { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, // samedi 12 décembre 2026
  day: { month: 'short', day: 'numeric' }, // 12 déc.
};

/** A calendar date: 'Sat, Dec 12' / 'sam. 12 déc.' (styles as formatDay in src/lib/dates.ts). */
export function siteDay(l: Locale, day: string | null | undefined, style: DayStyle = 'short'): string {
  if (l !== 'fr' || style === 'numeric') return D.formatDay(day, style);
  if (!day || Number.isNaN(D.parseDay(day).getTime())) return '';
  // the first of the month is "1er": "sam. 1er mai"
  return intlDay('fr', day, FR_DAY[style]).replace(/(^|\s)1 (?=\p{L})/u, (_m, sp: string) => `${sp}1er `);
}

/** A puck drop: '7:30 PM' / '19 h 30'. Without a time: `empty`, else 'TBA' / 'À confirmer'. */
export function siteTime(l: Locale, time: string | null | undefined, empty?: string): string {
  if (l !== 'fr') return D.formatTime(time, empty);
  if (!time || !Number.isFinite(Number(time.split(':')[0]))) return empty ?? 'À confirmer';
  return intlTime('fr', time);
}

/** A moment in a time zone: 'Sat, Dec 12, 2026, 7:45 PM' / 'sam. 12 déc. 2026 à 19 h 45'. */
export function siteStamp(l: Locale, at: Date | number | null | undefined, tz: string): string {
  if (l !== 'fr') return D.formatStamp(at, tz);
  if (at == null) return '';
  const p = D.localParts(at, tz);
  return `${siteDay('fr', p.date, 'medium')} à ${siteTime('fr', p.time)}`;
}

/** How long ago (or how soon): '3h ago' / 'il y a 3 h'. */
export function siteRelative(l: Locale, at: Date | number | null | undefined, now: number = Date.now()): string {
  if (l !== 'fr') return D.relativeTime(at, now);
  if (at == null) return '';
  const diff = (now - new Date(at).getTime()) / 1000;
  if (diff < 0) {
    const ahead = -diff;
    if (ahead < 3600) return `dans ${Math.max(1, Math.round(ahead / 60))} min`;
    if (ahead < 86400) return `dans ${Math.round(ahead / 3600)} h`;
    const days = Math.round(ahead / 86400);
    return days < 2 ? 'dans 1 jour' : `dans ${days} jours`;
  }
  if (diff < 60) return 'à l’instant';
  if (diff < 3600) return `il y a ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `il y a ${Math.floor(diff / 3600)} h`;
  if (diff < 86400 * 7) return `il y a ${Math.floor(diff / 86400)} j`;
  return siteDay('fr', new Date(at).toISOString().slice(0, 10), 'medium');
}

const ofMonth = (m0: number) => `2026-${String(m0 + 1).padStart(2, '0')}-15`;

/** A month's name (0 = January): 'December' / 'décembre'; short: 'Dec' / 'déc.'. */
export function monthName(l: Locale, m0: number, style: 'long' | 'short' = 'long'): string {
  if (l !== 'fr') return (style === 'long' ? D.MONTHS_LONG : D.MONTHS)[m0] ?? '';
  return m0 >= 0 && m0 < 12 ? intlDay('fr', ofMonth(m0), { month: style }) : '';
}

/** A month of a year ('2026-12'): 'December 2026' / 'décembre 2026'. */
export function monthOf(l: Locale, ym: string): string {
  const m0 = Number(ym.slice(5, 7)) - 1;
  return `${monthName(l, m0)} ${ym.slice(0, 4)}`.trim();
}

/** A day of the week (0 = Sunday): 'Sat' / 'sam.'; long: 'Saturday' / 'samedi'. */
export function weekdayName(l: Locale, dow: number, style: 'long' | 'short' = 'short'): string {
  if (l !== 'fr') return (style === 'long' ? D.DAYS_LONG : D.DAYS)[dow] ?? '';
  // 2026-11-01 was a Sunday
  return dow >= 0 && dow < 7 ? intlDay('fr', `2026-11-0${dow + 1}`, { weekday: style }) : '';
}

/** 1st, 2nd, 3rd / 1er (1re for a feminine word: place, période, ronde), 2e, 3e. */
export function ordinal(l: Locale, n: number, feminine = false): string {
  if (l !== 'fr') return enOrdinal(n);
  return n === 1 ? (feminine ? '1re' : '1er') : `${n}e`;
}

/** Numbers grouped the language's way: 1,234 / 1 234. */
export function count(l: Locale, n: number): string {
  return n.toLocaleString(intlLocale(l));
}

/** A players-of-the-week period: 'Dec 7–13, 2026' / '7 au 13 déc. 2026'; a month: 'December 2026' / 'décembre 2026'. */
export function starPeriodName(l: Locale, period: StarPeriod, start: string, end?: string): string {
  if (l !== 'fr') return enStarPeriod(period, start, end);
  if (period === 'month') return monthOf('fr', start.slice(0, 7));
  const [y1, m1, d1] = start.split('-').map(Number);
  const [y2, m2, d2] = (end ?? D.addDays(start, 6)).split('-').map(Number);
  const mon = (m: number) => monthName('fr', m - 1, 'short');
  if (y1 !== y2) return `${d1 === 1 ? '1er' : d1} ${mon(m1)} ${y1} au ${d2 === 1 ? '1er' : d2} ${mon(m2)} ${y2}`;
  if (m1 !== m2) return `${d1 === 1 ? '1er' : d1} ${mon(m1)} au ${d2 === 1 ? '1er' : d2} ${mon(m2)} ${y2}`;
  return `${d1 === 1 ? '1er' : d1} au ${d2} ${mon(m2)} ${y2}`;
}

/** An amount in cents: '$150.00' / '150,00 $' (English as formatMoney in src/lib/money.ts). */
export function siteMoney(l: Locale, cents: number | null | undefined, currency = 'cad'): string {
  if (l !== 'fr') return formatMoney(cents, currency);
  const cur = currency.toUpperCase();
  try {
    return new Intl.NumberFormat('fr-CA', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format((Number(cents) || 0) / 100);
  } catch {
    return `${((Number(cents) || 0) / 100).toFixed(2).replace('.', ',')} ${cur}`;
  }
}

/** A moment's day in a time zone, without the weekday: 'Jan 5, 2027' / '5 janv. 2027' (English as shortDate in src/lib/commerce/pricing.ts). */
export function siteShortDate(l: Locale, at: Date | number | null | undefined, tz: string): string {
  if (at == null) return '';
  const day = D.localParts(at, tz).date;
  if (l !== 'fr') return D.formatDay(day, 'medium').replace(/^\w+, /, '');
  return intlDay('fr', day, { day: 'numeric', month: 'short', year: 'numeric' }).replace(/^1 /, '1er ');
}
