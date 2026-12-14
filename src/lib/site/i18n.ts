// The public site's dates, times, periods and game statuses in the visitor's language. English
// output is exactly that of src/lib/dates.ts and src/lib/hockey/format.ts, so English pages don't
// change; French follows Quebec usage: "sam. 12 déc.", "19 h 30", "2e", "Prol.", "Final (prol.)".
// Dates and times come from src/lib/i18n/format.ts (the league pages use it too), so every page
// writes them the same way; these take the page's translator (t.locale) instead of the locale.
// Pure: safe on the server and in the browser.
import { createElement, Fragment, type ReactNode } from 'react';
import { clockRemainingMs, mmss, periodLabel, statusText, type StatusGame } from '@/lib/hockey/format';
import { num, type Translator, type Vars } from '@/lib/i18n';
import { monthName, monthOf, ordinal, siteDay, siteRelative, siteStamp, siteTime, weekdayName, type DayStyle } from '@/lib/i18n/format';

export type { DayStyle };

const noon = (day: string) => new Date(`${day.slice(0, 10)}T12:00:00Z`);

/** A calendar date: "Sat, Dec 12" / "sam. 12 déc."; medium adds the year, long spells it out, day is "Dec 12" / "12 déc.". */
export function dayText(t: Translator, day: string | null | undefined, style: DayStyle = 'short'): string {
  return siteDay(t.locale, day, style);
}

/** A month and its year: "December 2026" / "décembre 2026" (short: "Dec" / "déc."). */
export function monthText(t: Translator, day: string, style: 'long' | 'short' = 'long'): string {
  if (Number.isNaN(noon(day).getTime())) return '';
  return style === 'long' ? monthOf(t.locale, day.slice(0, 7)) : monthName(t.locale, Number(day.slice(5, 7)) - 1, 'short');
}

/** A weekday's short name: "Sat" / "sam.". */
export function weekdayText(t: Translator, day: string): string {
  const d = noon(day);
  return Number.isNaN(d.getTime()) ? '' : weekdayName(t.locale, d.getUTCDay());
}

/** A clock time: "7:30 PM" / "19 h 30"; none: the `empty` text, translated ("TBA" / "À confirmer"). */
export function timeText(t: Translator, time: string | null | undefined, empty = 'TBA'): string {
  return siteTime(t.locale, time, t(empty));
}

/** A moment in a time zone: "Sat, Dec 12, 2026, 7:45 PM" / "sam. 12 déc. 2026 à 19 h 45". */
export function stampText(t: Translator, at: Date | number | null | undefined, tz: string): string {
  return siteStamp(t.locale, at, tz);
}

/** How long ago: "5m ago", "in 2 h" / "il y a 5 min", "dans 2 h"; past a week, the date. */
export function agoText(t: Translator, at: Date | number | null | undefined, now: number = Date.now()): string {
  return siteRelative(t.locale, at, now);
}

/** A percentage written in English ("45%", "<1%", "33.3%"), in French "45 %", "<1 %", "33,3 %". */
export function pctIn(t: Translator, text: string): string {
  return t.locale === 'fr' ? num('fr', text).replace(/\s?%/, '\u00a0%') : text;
}

/** A rank: "1st", "2nd" / "1er", "2e". */
export function ordinalText(t: Translator, n: number): string {
  return ordinal(t.locale, n);
}

/**
 * A sentence with links or other markup in it, in the page's language: richText(t, 'Served by
 * {player}', { player: <Link…/> }). The whole sentence is translated, then each {name} in `nodes`
 * is put where the translation has it; `vars` fill plain text.
 */
export function richText(t: Translator, text: string, nodes: Record<string, ReactNode>, vars?: Vars): ReactNode[] {
  return t(text, vars).split(/(\{\w+\})/).filter(Boolean).map((part, i) => {
    const k = /^\{(\w+)\}$/.exec(part)?.[1];
    return k && k in nodes ? createElement(Fragment, { key: i }, nodes[k]) : part;
  });
}

/** A period's short name: "1st", "OT", "2OT" / "1re", "Prol.", "2e prol.". */
export function periodText(t: Translator, p: number | null | undefined, regulation = 3): string {
  if (t.locale !== 'fr') return periodLabel(p, regulation);
  const n = Number(p);
  if (!n) return '';
  if (n <= regulation) return n === 1 ? '1re' : `${n}e`;
  const ot = n - regulation;
  return ot === 1 ? 'Prol.' : `${ot}e prol.`;
}

/** A period name made in English elsewhere ("1st", "4th", "OT", "2OT", "SO"), in the page's language. */
export function periodWord(t: Translator, label: string | null | undefined): string {
  const s = String(label ?? '');
  if (t.locale !== 'fr' || !s) return s;
  let m = /^(\d+)(?:st|nd|rd|th)$/.exec(s);
  if (m) return m[1] === '1' ? '1re' : `${m[1]}e`;
  m = /^(\d+)OT$/.exec(s);
  if (m) return `${m[1]}e prol.`;
  return t(s);
}

/** A period as a heading: "1st period", "Overtime", "2OT" / "1re période", "Prolongation", "2e prolongation". */
export function periodHeading(t: Translator, label: string): string {
  if (label === 'OT') return t('Overtime');
  if (label === 'SO') return t('Shootout');
  const ot = /^(\d+)OT$/.exec(label);
  if (ot) return t.locale === 'fr' ? `${ot[1]}e prolongation` : label;
  return t('{period} period', { period: periodWord(t, label) });
}

/** An intermission on a scoreboard (`label` from periodText): "End 2nd" / "Fin 2e", as the game clock says it. */
export function endOfPeriod(t: Translator, label: string): string {
  return t('End {period}', { period: label });
}

/** A final score's label: "Final", "Final/OT", "Final/SO" / "Final", "Final (prol.)", "Final (TB)", as the game clock says it. */
export function finalText(t: Translator, finalType: string | null | undefined): string {
  if (!finalType || finalType === 'REG') return t('Final');
  return finalType === 'OT' || finalType === 'SO' ? t(`Final/${finalType}`) : `Final/${finalType}`;
}

/** A game's status in a few words: 'Final/OT', '2nd 12:04', 'End 1st', '7:30 PM', 'Postponed' (src/lib/hockey/format.ts), in the page's language. */
export function statusLine(t: Translator, g: StatusGame, regulation = 3, now = Date.now()): string {
  if (t.locale !== 'fr') return statusText(g, regulation, now);
  switch (g.status) {
    case 'final':
      return finalText(t, g.finalType);
    case 'live': {
      const pl = periodText(t, g.period || 1, regulation) || '1re';
      if (g.intermission) return endOfPeriod(t, pl);
      const rem = clockRemainingMs(g, now);
      return rem != null ? `${pl} ${mmss(Math.ceil(rem / 1000))}` : pl;
    }
    case 'postponed':
      return t('Postponed');
    case 'cancelled':
      return t('Cancelled');
    default:
      return timeText(t, g.time);
  }
}
