// Days an official can't work (official_blackouts), the rules (no database here): a run of days, one
// day or more, with an optional note, marked by the official from their account or by the league
// office; who is away on a given day; the list in order (away now, then coming up, then over); and
// the words for a period ("Sat, Dec 19 – Mon, Dec 21").
import { addDays, daysBetween, formatDay, isIsoDay } from '@/lib/dates';

/** a period is at most a year */
export const MAX_AWAY_DAYS = 366;
export const AWAY_NOTE_MAX = 200;

export interface Away {
  startsOn: string;
  endsOn: string;
  note: string | null;
}

export interface Blackout extends Away {
  id: number;
  officialId: number;
}

export type AwayCheck = { ok: true; value: Away } | { ok: false; error: string; field: 'startsOn' | 'endsOn' | 'note' };

/** A period as typed: the first day, the last day (empty: the same day) and a note. It must not be over already. */
export function checkAway(input: { startsOn?: unknown; endsOn?: unknown; note?: unknown }, today: string): AwayCheck {
  const startsOn = String(input.startsOn ?? '').trim();
  const typedEnd = String(input.endsOn ?? '').trim();
  const note = String(input.note ?? '').replace(/\s+/g, ' ').trim();
  if (!isIsoDay(startsOn)) return { ok: false, error: 'Pick the first day you can’t work.', field: 'startsOn' };
  if (typedEnd && !isIsoDay(typedEnd)) return { ok: false, error: 'Pick the last day, or leave it empty for a single day.', field: 'endsOn' };
  const endsOn = typedEnd || startsOn;
  if (endsOn < startsOn) return { ok: false, error: 'The last day comes before the first one.', field: 'endsOn' };
  if (endsOn < today) return { ok: false, error: 'Those days are over. Pick days from today on.', field: typedEnd ? 'endsOn' : 'startsOn' };
  if (daysBetween(startsOn, endsOn) + 1 > MAX_AWAY_DAYS) return { ok: false, error: 'Mark at most a year at a time.', field: 'endsOn' };
  if (note.length > AWAY_NOTE_MAX) return { ok: false, error: `Keep the note to ${AWAY_NOTE_MAX} characters.`, field: 'note' };
  return { ok: true, value: { startsOn, endsOn, note: note || null } };
}

/** Does the period cover the day? */
export const covers = (b: Pick<Away, 'startsOn' | 'endsOn'>, day: string): boolean => b.startsOn <= day && day <= b.endsOn;

/** Do the period and the dates from–to share a day? */
export const overlaps = (b: Pick<Away, 'startsOn' | 'endsOn'>, from: string, to: string): boolean => b.startsOn <= to && b.endsOn >= from;

/** How many days the period has. */
export const awayDays = (b: Pick<Away, 'startsOn' | 'endsOn'>): number => daysBetween(b.startsOn, b.endsOn) + 1;

/** Who is away when: a lookup of the period that keeps an official away on a day (null: free). */
export function awayLookup<B extends Pick<Blackout, 'officialId' | 'startsOn' | 'endsOn'>>(list: B[]): (officialId: number, day: string) => B | null {
  const by = new Map<number, B[]>();
  for (const b of list) by.set(b.officialId, [...(by.get(b.officialId) ?? []), b]);
  return (officialId, day) => by.get(officialId)?.find(b => covers(b, day)) ?? null;
}

/** The list in order: away now (back soonest first), coming up (soonest first), over (latest first). */
export function sortAway<B extends Pick<Away, 'startsOn' | 'endsOn'> & { id: number }>(list: B[], today: string): { now: B[]; next: B[]; past: B[] } {
  const now = list.filter(b => covers(b, today)).sort((a, b) => a.endsOn.localeCompare(b.endsOn) || a.id - b.id);
  const next = list.filter(b => b.startsOn > today).sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn) || a.id - b.id);
  const past = list.filter(b => b.endsOn < today).sort((a, b) => b.endsOn.localeCompare(a.endsOn) || b.id - a.id);
  return { now, next, past };
}

/** "Sat, Dec 19" · "Sat, Dec 19 – Mon, Dec 21" · with the year when it isn't this year's. */
export function awayPeriod(b: Pick<Away, 'startsOn' | 'endsOn'>, today?: string): string {
  const year = today?.slice(0, 4);
  const style = year && (b.startsOn.slice(0, 4) !== year || b.endsOn.slice(0, 4) !== year) ? 'medium' : 'short';
  if (b.startsOn === b.endsOn) return formatDay(b.startsOn, style);
  return `${formatDay(b.startsOn, style)} – ${formatDay(b.endsOn, style)}`;
}

/** "Away until Mon, Dec 21" (away now) or "Away Sat, Dec 19 – Mon, Dec 21" (coming up). */
export function awayWords(b: Pick<Away, 'startsOn' | 'endsOn'>, today: string): string {
  if (covers(b, today)) return b.endsOn === today ? 'Away today' : `Away until ${formatDay(b.endsOn, 'short')}`;
  return b.startsOn === addDays(today, 1) && b.endsOn === b.startsOn ? 'Away tomorrow' : `Away ${awayPeriod(b, today)}`;
}
