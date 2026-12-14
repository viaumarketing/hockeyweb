// The public site's languages: English and French. Text is written in English in the code and
// passed through a translator (t('Standings') → "Classement"); the English text is the key, so a
// string without a French entry stays readable. A word with two meanings carries its context after
// '|' ('SO|shutouts'): English shows the part before it. Works on the server and in the browser.
import type { Locale } from '@/db/schema/types';
import { FR } from './fr';

export type { Locale };
export const LOCALES: readonly Locale[] = ['en', 'fr'];
export const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'fr';
export const LOCALE_NAME: Record<Locale, string> = { en: 'English', fr: 'Français' };
/** For lang attributes and Intl. */
export const intlLocale = (l: Locale): string => (l === 'fr' ? 'fr-CA' : 'en-CA');

export type Vars = Record<string, string | number>;

export interface Translator {
  /** The text in this language, with {name} filled from vars. */
  (text: string, vars?: Vars): string;
  locale: Locale;
  /** A count: n(3, 'one game', '{n} games') → "3 matchs". French treats 0 and 1 as singular. */
  n: (count: number, one: string, many: string, vars?: Vars) => string;
}

const fill = (s: string, vars?: Vars): string =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;

const cache = new Map<Locale, Translator>();

export function translator(locale: Locale): Translator {
  const hit = cache.get(locale);
  if (hit) return hit;
  const dict: Record<string, string> | null = locale === 'fr' ? FR : null;
  const plain = (text: string) => dict?.[text] ?? (text.includes('|') ? text.slice(0, text.indexOf('|')) : text);
  const t = ((text: string, vars?: Vars) => fill(plain(text), vars)) as Translator;
  t.locale = locale;
  t.n = (count, one, many, vars) => {
    const singular = locale === 'fr' ? Math.abs(count) < 2 : count === 1;
    const text = singular ? one : many;
    return fill(plain(text), { n: count, ...vars });
  };
  cache.set(locale, t);
  return t;
}

/** Numbers written with a decimal point ("2.45", ".915", "33.3%") get a decimal comma in French. */
export function num(l: Locale, s: string | number): string {
  const text = String(s);
  return l === 'fr' ? text.replace(/(^|[\d\s-])\.(\d)/g, '$1,$2') : text;
}

const dayOf = (day: string) => new Date(`${day.slice(0, 10)}T12:00:00Z`);

/** A calendar date ("2026-12-13") in this language: "Sat, Dec 13" / "sam. 13 déc." */
export function formatDay(l: Locale, day: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }): string {
  return new Intl.DateTimeFormat(intlLocale(l), { ...opts, timeZone: 'UTC' }).format(dayOf(day));
}

/** A clock time ("19:30") in this language: "7:30 PM" / "19 h 30". */
export function formatTime(l: Locale, time: string | null | undefined): string {
  if (!time) return '';
  const [h, m] = time.split(':').map(Number);
  if (l === 'fr') return `${h} h ${String(m || 0).padStart(2, '0')}`;
  const hh = h % 12 || 12;
  return `${hh}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
