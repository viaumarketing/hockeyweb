// Dates and times as people type them into forms and spreadsheets. Anything that could be read two
// ways (03/04/2027) is refused rather than guessed.
import { MONTHS } from '@/lib/dates';

const pad = (n: number) => String(n).padStart(2, '0');

/** A real calendar day, or null (2027-02-30 is not one). */
export function isoDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d));
  const ok = dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y > 1900 && y < 2100;
  return ok ? `${y}-${pad(m)}-${pad(d)}` : null;
}

const monthOf = (w: string) => {
  const i = MONTHS.findIndex(m => w.toLowerCase().startsWith(m.toLowerCase()));
  return i >= 0 ? i + 1 : 0;
};

/**
 * 2027-01-08, 2027/1/8, 8/1/2027 or 1/8/2027 when the day gives it away (one number over 12),
 * Jan 8 2027, 8 January 2027. Null when it isn't a date or could be two.
 */
export function readDay(input: string | null | undefined): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const a = +m[1];
    const b = +m[2];
    const y = +m[3];
    if (a > 12 && b <= 12) return isoDate(y, b, a);
    if (b > 12 && a <= 12) return isoDate(y, a, b);
    if (a === b) return isoDate(y, a, b);
    return null;
  }
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
  if (m && monthOf(m[1])) return isoDate(+m[3], monthOf(m[1]), +m[2]);
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/);
  if (m && monthOf(m[2])) return isoDate(+m[3], monthOf(m[2]), +m[1]);
  return null;
}

export class TimeError extends Error {}

/** '19:30', '7:30 PM', '7:30pm', '7pm', '1930' → '19:30'; empty → null; anything else throws. */
export function parseClock(input: string | null | undefined): string | null {
  const s = String(input ?? '').trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  if (!s || s === 'tba' || s === 'tbd') return null;
  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(?::\d{2})?(am|pm|a|p)?$/);
  if (!m) throw new TimeError(`"${input}" isn't a time. Use 19:30 or 7:30 PM.`);
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]) {
    if (h < 1 || h > 12) throw new TimeError(`"${input}" isn't a time.`);
    const pm = m[3].startsWith('p');
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (h > 23 || min > 59) throw new TimeError(`"${input}" isn't a time.`);
  return `${pad(h)}:${pad(min)}`;
}

/** A time column from the database ('19:30:00') as the form shows it ('19:30'). */
export const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : '');

/** One date per line (or separated by commas or semicolons), each with an optional time: "2027-01-08 7:30 PM". */
export function parseDateList(text: string, defaultTime: string | null): { rows: { date: string; time: string | null }[]; errors: string[] } {
  const rows: { date: string; time: string | null }[] = [];
  const errors: string[] = [];
  for (const raw of String(text || '').split(/[\n,;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    // the date is everything up to a time-looking ending
    const m = line.match(/^(.*?)(?:\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a|p)?))?$/i);
    const date = readDay(m?.[1] ?? line) ?? readDay(line);
    if (!date) {
      errors.push(line);
      continue;
    }
    try {
      const time = m?.[2] && readDay(m[1]) ? parseClock(m[2]) : defaultTime;
      rows.push({ date, time });
    } catch {
      errors.push(line);
    }
  }
  return { rows, errors };
}
