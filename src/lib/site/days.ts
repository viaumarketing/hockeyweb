// Picking the day a scoreboard shows, and the days around it. Pure functions.
import { addDays } from '@/lib/dates';

export interface DayPick {
  /** the day shown */
  date: string;
  /** the closest earlier and later days with games */
  prev: string | null;
  next: string | null;
}

/**
 * The day to show from a requested one (?date=), or else today when it has games, else the
 * latest day before today with games, else the first day with games, else today.
 * `dates` are the days with games, sorted.
 */
export function pickDay(dates: string[], requested: string | null | undefined, today: string): DayPick {
  let date: string;
  if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested)) date = requested;
  else if (dates.includes(today)) date = today;
  else date = [...dates].reverse().find(d => d <= today) ?? dates.find(d => d > today) ?? today;
  return { date, prev: [...dates].reverse().find(d => d < date) ?? null, next: dates.find(d => d > date) ?? null };
}

export interface StripDay {
  date: string;
  hasGames: boolean;
  isToday: boolean;
  selected: boolean;
}

/** A week of days around the shown one, for the date strip. */
export function dayStrip(dates: string[], date: string, today: string, before = 3, after = 3): StripDay[] {
  const has = new Set(dates);
  const out: StripDay[] = [];
  for (let i = -before; i <= after; i++) {
    const d = addDays(date, i);
    out.push({ date: d, hasGames: has.has(d), isToday: d === today, selected: d === date });
  }
  return out;
}

/** "2026-12" months that have games, for the schedule's month filter. */
export function monthsOf(dates: string[]): string[] {
  return [...new Set(dates.map(d => d.slice(0, 7)))].sort();
}
