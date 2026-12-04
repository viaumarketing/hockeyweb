'use strict';
// iCalendar feeds so fans can subscribe to a team's schedule in Google/Apple/Outlook calendars.

function esc(s) {
  return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = ' ' + line.slice(74); }
  out.push(line);
  return out.join('\r\n');
}
function stamp(d) { return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }

function buildCalendar({ name, games, tz, host }) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//HockeyWeb//League Schedule//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, `X-WR-TIMEZONE:${tz}`,
  ];
  const now = stamp(new Date());
  for (const g of games) {
    const d = g.date.replace(/-/g, '');
    const [h, m] = (g.time || '19:00').split(':').map(Number);
    const endMin = h * 60 + m + 150;
    const t = `${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00`;
    const endT = endMin >= 24 * 60 ? '235900' : `${String(Math.floor(endMin / 60)).padStart(2, '0')}${String(endMin % 60).padStart(2, '0')}00`;
    let summary = `${g.away.abbr} @ ${g.home.abbr}`;
    if (g.status === 'final') summary = `${g.away.abbr} ${g.away_score} @ ${g.home.abbr} ${g.home_score} (Final${g.final_type && g.final_type !== 'REG' ? '/' + g.final_type : ''})`;
    if (g.status === 'postponed') summary += ' (Postponed)';
    if (g.status === 'cancelled') summary += ' (Cancelled)';
    lines.push('BEGIN:VEVENT', `UID:game-${g.id}@${host}`, `DTSTAMP:${now}`,
      `DTSTART;TZID=${tz}:${d}T${t}`, `DTEND;TZID=${tz}:${d}T${endT}`,
      `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(`${g.away.city} ${g.away.name} at ${g.home.city} ${g.home.name}`)}`,
      `LOCATION:${esc(g.venue || g.home.arena || '')}`, `URL:https://${host}/games/${g.id}`,
      g.status === 'cancelled' ? 'STATUS:CANCELLED' : 'STATUS:CONFIRMED', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = { buildCalendar };
