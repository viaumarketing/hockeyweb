// iCalendar feeds: a league's or a team's schedule in Google, Apple or Outlook calendars.
// Times are written in UTC, which every calendar reads the same way and shows in its own time
// zone (a named zone would need its rules written out in the file). Pure functions.
import { addDays, zonedToUtc } from '@/lib/dates';

/** Minutes a game takes in the calendar. */
const LENGTH_MIN = 150;

export interface CalendarGame {
  id: number;
  date: string;
  time: string | null;
  status: string;
  gameType: string;
  gameNumber: string | null;
  finalType: string | null;
  homeScore: number;
  awayScore: number;
  home: { city: string | null; name: string };
  away: { city: string | null; name: string };
  venue: string | null;
  notes: string | null;
  streamUrl: string | null;
}

export function icsEscape(s: unknown): string {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Lines are at most 75 bytes; longer ones continue on the next line after a space, never inside a character. */
export function icsFold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let n = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (n + b > 75) {
      out.push(cur);
      cur = ' ';
      n = 1;
    }
    cur += ch;
    n += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const ymd = (iso: string) => iso.replace(/-/g, '');
const name = (t: { city: string | null; name: string }) => `${t.city ? `${t.city} ` : ''}${t.name}`.trim();

function summary(g: CalendarGame): string {
  const A = name(g.away);
  const H = name(g.home);
  if (g.status === 'final') return `${A} ${g.awayScore}, ${H} ${g.homeScore} (Final${g.finalType && g.finalType !== 'REG' ? `/${g.finalType}` : ''})`;
  return `${A} at ${H}${g.status === 'postponed' ? ' (Postponed)' : g.status === 'cancelled' ? ' (Cancelled)' : ''}`;
}

export function buildCalendar(o: { name: string; games: CalendarGame[]; tz: string; gameUrl: (id: number) => string; host: string; now?: number }): string {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HockeyWeb//League Schedule//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(o.name)}`, `X-WR-TIMEZONE:${o.tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H',
  ];
  const stamp = utc(o.now ?? Date.now());
  for (const g of o.games) {
    const url = o.gameUrl(g.id);
    const about = [
      `${name(g.away)} at ${name(g.home)}`,
      g.gameType === 'playoff' ? `Playoffs${g.gameNumber ? ` · Game ${String(g.gameNumber).replace(/\D/g, '') || g.gameNumber}` : ''}` : g.gameType === 'exhibition' ? 'Exhibition' : '',
      g.notes || '',
      g.streamUrl && g.status !== 'final' ? `Watch: ${g.streamUrl}` : '',
      url,
    ].filter(Boolean).join('\n');
    // a game with no time yet is an all-day event on its date
    const when = g.time
      ? (start => [`DTSTART:${utc(start)}`, `DTEND:${utc(start + LENGTH_MIN * 60_000)}`])(zonedToUtc(g.date, g.time, o.tz).getTime())
      : [`DTSTART;VALUE=DATE:${ymd(g.date)}`, `DTEND;VALUE=DATE:${ymd(addDays(g.date, 1))}`];
    lines.push(
      'BEGIN:VEVENT', `UID:game-${g.id}@${o.host}`, `DTSTAMP:${stamp}`, ...when,
      `SUMMARY:${icsEscape(summary(g))}`, `DESCRIPTION:${icsEscape(about)}`, `LOCATION:${icsEscape(g.venue || '')}`, `URL:${url}`,
      g.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(icsFold).join('\r\n')}\r\n`;
}
