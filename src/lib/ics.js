'use strict';
// iCalendar feeds so fans can subscribe to a team's schedule in Google, Apple or Outlook calendars.
// Game times are written in UTC: every calendar reads those the same way and shows them in its own
// time zone (a named zone would need its rules written out in the file, or Outlook guesses).
const fmt = require('./format');

const LENGTH = 150;   // minutes a game takes in the calendar

function esc(s) {
  return String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}
// Lines are at most 75 bytes; longer ones go on below, starting with a space. Never inside a letter.
function fold(line) {
  const out = [];
  let cur = '', n = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (n + b > 75) { out.push(cur); cur = ' '; n = 1; }
    cur += ch;
    n += b;
  }
  out.push(cur);
  return out.join('\r\n');
}
const utc = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const ymd = iso => iso.replace(/-/g, '');
const nextDay = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };

// The rink a game is at, with its address when it's the home team's own rink.
function location(g) {
  const place = g.venue || g.home.arena || '';
  const addr = g.home.arena_address && (!g.venue || g.venue === g.home.arena) ? g.home.arena_address : '';
  return [place, addr].filter(Boolean).join(', ');
}

function summary(g) {
  const A = fmt.teamName(g.away), H = fmt.teamName(g.home);
  if (g.status === 'final') return `${A} ${g.away_score}, ${H} ${g.home_score} (Final${g.final_type && g.final_type !== 'REG' ? '/' + g.final_type : ''})`;
  return `${A} at ${H}${g.status === 'postponed' ? ' (Postponed)' : g.status === 'cancelled' ? ' (Cancelled)' : ''}`;
}

function buildCalendar({ name, games, tz, origin, host }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HockeyWeb//League Schedule//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, `X-WR-TIMEZONE:${tz}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H',
  ];
  const now = utc(Date.now());
  for (const g of games) {
    const url = `${origin}/games/${g.id}`;
    const stream = g.stream_url || (['scheduled', 'live'].includes(g.status) && g.home.stream_url) || '';
    const about = [
      `${fmt.teamName(g.away)} at ${fmt.teamName(g.home)}`,
      g.series_label ? `${g.series_label}${/\d/.test(g.game_number || '') ? ' · Game ' + String(g.game_number).replace(/\D/g, '') : ''}` : g.game_type === 'exhibition' ? 'Exhibition' : '',
      g.notes || '',
      stream ? `Watch: ${stream}` : '',
      url,
    ].filter(Boolean).join('\n');
    // a game with no time yet shows as an all-day event on its date
    const when = g.time
      ? (start => [`DTSTART:${utc(start)}`, `DTEND:${utc(start + LENGTH * 60000)}`])(fmt.zonedEpoch(g.date, g.time, tz))
      : [`DTSTART;VALUE=DATE:${ymd(g.date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(g.date))}`];
    lines.push('BEGIN:VEVENT', `UID:game-${g.id}@${host}`, `DTSTAMP:${now}`, ...when,
      `SUMMARY:${esc(summary(g))}`, `DESCRIPTION:${esc(about)}`, `LOCATION:${esc(location(g))}`, `URL:${url}`,
      g.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { buildCalendar };
