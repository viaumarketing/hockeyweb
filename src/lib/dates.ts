// Dates and times. A game's date is a calendar day in its league's time zone ('2026-12-13');
// its time is the local puck drop ('19:30:00'). Leagues can be in different time zones, so
// "today" and "now" always come with one.

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDay(s: unknown): boolean {
  return typeof s === 'string' && ISO_DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

/** A calendar day as a Date at UTC midnight (for arithmetic only). */
export function parseDay(day: string): Date {
  return new Date(`${day.slice(0, 10)}T00:00:00Z`);
}

export function toDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return toDay(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

export function dayOfWeek(day: string): number {
  return parseDay(day).getUTCDay();
}

/** The date and time a moment shows on a clock in this time zone. */
export function localParts(at: Date | number, tz: string): { date: string; time: string } {
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(at)).map(x => [x.type, x.value]),
    );
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    const iso = new Date(at).toISOString();
    return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
  }
}

/** Today's date in this time zone. */
export function todayIn(tz: string, now: Date | number = Date.now()): string {
  return localParts(now, tz).date;
}

function offsetMs(utcMs: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(utcMs)).map(x => [x.type, x.value]),
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** The moment a local date and time happen in a time zone (daylight saving time included). */
export function zonedToUtc(day: string, time: string | null | undefined, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  const [hh, mm] = String(time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh || 0, mm || 0);
  try {
    const off1 = offsetMs(guess, tz);
    let utc = guess - off1;
    const off2 = offsetMs(utc, tz);
    if (off2 !== off1) utc = guess - off2;
    return new Date(utc);
  } catch {
    return new Date(guess);
  }
}

/** 'Sat, Dec 12' (short) · 'Sat, Dec 12, 2026' (medium) · 'Saturday, December 12, 2026' (long) · 'Dec 12' (day) */
export function formatDay(day: string | null | undefined, style: 'short' | 'medium' | 'long' | 'day' | 'numeric' = 'short'): string {
  if (!day) return '';
  const d = parseDay(day);
  if (Number.isNaN(d.getTime())) return '';
  const dow = d.getUTCDay(), mon = d.getUTCMonth(), dd = d.getUTCDate(), y = d.getUTCFullYear();
  switch (style) {
    case 'long': return `${DAYS_LONG[dow]}, ${MONTHS_LONG[mon]} ${dd}, ${y}`;
    case 'medium': return `${DAYS[dow]}, ${MONTHS[mon]} ${dd}, ${y}`;
    case 'day': return `${MONTHS[mon]} ${dd}`;
    case 'numeric': return day.slice(0, 10);
    default: return `${DAYS[dow]}, ${MONTHS[mon]} ${dd}`;
  }
}

/** '19:30' or '19:30:00' → '7:30 PM'. Empty: 'TBA'. */
export function formatTime(t: string | null | undefined, empty = 'TBA'): string {
  if (!t) return empty;
  const [h, m] = t.split(':').map(Number);
  if (!Number.isFinite(h)) return empty;
  const ap = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m || 0).padStart(2, '0')} ${ap}`;
}

/** A moment in a time zone: 'Sat, Dec 12, 2026, 7:45 PM' */
export function formatStamp(at: Date | number | null | undefined, tz: string): string {
  if (at == null) return '';
  const p = localParts(at, tz);
  return `${formatDay(p.date, 'medium')}, ${formatTime(p.time)}`;
}

export function relativeTime(at: Date | number | null | undefined, now: number = Date.now()): string {
  if (at == null) return '';
  const diff = (now - new Date(at).getTime()) / 1000;
  if (diff < 0) {
    const ahead = -diff;
    if (ahead < 3600) return `in ${Math.max(1, Math.round(ahead / 60))} min`;
    if (ahead < 86400) return `in ${Math.round(ahead / 3600)} h`;
    return `in ${Math.round(ahead / 86400)} days`;
  }
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return formatDay(new Date(at).toISOString().slice(0, 10), 'medium');
}

/** Age on a date (default today), from a 'YYYY-MM-DD' birthdate. */
export function ageOn(birthdate: string | null | undefined, onDay?: string): number | null {
  if (!birthdate) return null;
  const b = parseDay(birthdate);
  const d = onDay ? parseDay(onDay) : new Date();
  let a = d.getUTCFullYear() - b.getUTCFullYear();
  if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) a--;
  return a;
}

/** Parse what someone typed: 2027-01-08, Jan 8 2027, 8 Jan 2027, 01/08/2027 (month first only when unambiguous). */
export function parseLooseDay(input: string | null | undefined): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (isIsoDay(s)) return s;
  const mon = (w: string) => MONTHS.findIndex(m => w.toLowerCase().startsWith(m.toLowerCase()));
  let m = s.match(/^([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && mon(m[1]) >= 0) return toDay(new Date(Date.UTC(+m[3], mon(m[1]), +m[2])));
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{4})$/);
  if (m && mon(m[2]) >= 0) return toDay(new Date(Date.UTC(+m[3], mon(m[2]), +m[1])));
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) {
    const a = +m[1], b = +m[2];
    if (a > 12 && b <= 12) return toDay(new Date(Date.UTC(+m[3], b - 1, a)));
    if (b > 12 && a <= 12) return toDay(new Date(Date.UTC(+m[3], a - 1, b)));
    if (a === b) return toDay(new Date(Date.UTC(+m[3], a - 1, b)));
    return null; // 03/04/2009 could be read two ways
  }
  return null;
}

/** Parse a typed time: '7:30 PM', '19:30', '7pm' → '19:30'. */
export function parseLooseTime(input: string | null | undefined): string | null {
  const s = String(input ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    if (m[3].startsWith('p') && h !== 12) h += 12;
    if (m[3].startsWith('a') && h === 12) h = 0;
  }
  if (h > 23 || mi > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}
