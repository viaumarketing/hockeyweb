'use strict';
// Formatting helpers shared by templates, API and live updates.

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parseISO(d) {
  const [y, m, day] = String(d).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, day || 1));
}
function toISO(dt) {
  return dt.toISOString().slice(0, 10);
}
function addDays(iso, n) {
  const d = parseISO(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return toISO(d);
}
function dayOfWeek(iso) {
  return parseISO(iso).getUTCDay();
}
function todayISO(tz) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
// now as the league's wall clock shows it, 'YYYY-MM-DD HH:MM:SS' (how story times are stored)
function nowLocal(tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
  } catch {
    return new Date().toISOString().slice(0, 19).replace('T', ' ');
  }
}
function nowMinutes(tz) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'America/Toronto', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const [h, m] = parts.split(':').map(Number);
  return h * 60 + m;
}

function fmtDate(iso, style = 'short') {
  if (!iso) return '';
  const d = parseISO(iso);
  const dow = DAYS[d.getUTCDay()];
  const mon = MONTHS[d.getUTCMonth()];
  if (style === 'long') return `${dow}, ${mon} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  if (style === 'medium') return `${dow.slice(0, 3)}, ${mon.slice(0, 3)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  if (style === 'day') return `${mon.slice(0, 3)} ${d.getUTCDate()}`;
  if (style === 'dow') return dow.slice(0, 3);
  if (style === 'month') return `${mon} ${d.getUTCFullYear()}`;
  return `${dow.slice(0, 3)}, ${mon.slice(0, 3)} ${d.getUTCDate()}`;
}

function fmtTime(t) {
  if (!t) return 'TBA';
  const [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${ap}`;
}

function mmss(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}
function parseMMSS(str) {
  if (str == null || str === '') return 0;
  const s = String(str).trim();
  if (/^\d+$/.test(s)) return Number(s) * 60;
  const m = s.match(/^(\d{1,3}):(\d{1,2})$/);
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function periodLabel(p, gameType) {
  p = Number(p);
  if (!p) return '';
  if (p === 1) return '1st';
  if (p === 2) return '2nd';
  if (p === 3) return '3rd';
  if (gameType === 'playoff') return p === 4 ? 'OT' : `${p - 3}OT`;
  return p === 4 ? 'OT' : `${p - 3}OT`;
}

function periodLengthSec(p, gameType, s) {
  if (p <= 3) return s.period_minutes * 60;
  return (gameType === 'playoff' ? s.playoff_ot_minutes : s.ot_minutes) * 60;
}

function clockRemaining(g, nowMs = Date.now(), anyMode = false) {
  // a game timed on the arena clock has no clock here: the site shows the period only
  if (g.clock_remaining == null || (g.clock_mode === 'arena' && !anyMode)) return null;
  if (!g.clock_running || !g.clock_set_at) return g.clock_remaining;
  return Math.max(0, g.clock_remaining - Math.floor((nowMs - g.clock_set_at) / 1000));
}

function statusText(g) {
  switch (g.status) {
    case 'final':
      return g.final_type && g.final_type !== 'REG' ? `Final/${g.final_type}` : 'Final';
    case 'live': {
      if (g.intermission) return `End ${periodLabel(g.period, g.game_type)}`;
      const rem = clockRemaining(g);
      return `${periodLabel(g.period, g.game_type) || '1st'}${rem != null ? ' ' + mmss(rem) : ''}`;
    }
    case 'postponed': return 'Postponed';
    case 'cancelled': return 'Cancelled';
    default: return fmtTime(g.time);
  }
}

function pct(n, digits = 3) {
  if (n == null || isNaN(n)) return '-';
  const s = Number(n).toFixed(digits);
  return s.startsWith('0') ? s.slice(1) : s;
}
function num(n, digits = 2) {
  if (n == null || isNaN(n)) return '-';
  return Number(n).toFixed(digits);
}

function age(birthdate, onDate) {
  if (!birthdate) return '';
  const b = parseISO(birthdate);
  const d = onDate ? parseISO(onDate) : new Date();
  let a = d.getUTCFullYear() - b.getUTCFullYear();
  if (d.getUTCMonth() < b.getUTCMonth() || (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())) a--;
  return a;
}

function slugify(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'item';
}

function teamName(t) {
  return t ? `${t.city} ${t.name}` : '';
}

const POSITIONS = { C: 'Centre', LW: 'Left Wing', RW: 'Right Wing', F: 'Forward', D: 'Defence', G: 'Goalie' };
function posName(p) { return POSITIONS[p] || p || ''; }
// 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st
function ordinal(n) { const v = n % 100; return n + (v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')); }
function isGoalie(p) { return p === 'G'; }

function initials(first, last) {
  return `${(first || '').charAt(0)}${(last || '').charAt(0)}`.toUpperCase();
}

function safeColor(c, fallback = '#0b2346') {
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(String(c || '')) ? c : fallback;
}

// Readable text colour (black/white) for a background hex colour.
function contrastText(hex) {
  const c = safeColor(hex).slice(1);
  const full = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? '#0f172a' : '#ffffff';
}

// Epoch ms for a local date/time in a time zone (for countdowns).
function zonedEpoch(date, time, tz) {
  const [y, m, d] = String(date).split('-').map(Number);
  const [h, mi] = String(time || '19:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
    const get = t => Number(parts.find(p => p.type === t).value);
    const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    return guess - (asUTC - guess);
  } catch {
    return guess;
  }
}

// Only allow same-site uploads or http(s) URLs (used in style/src attributes).
function safeUrl(u) {
  const v = String(u || '').trim();
  return /^(?:(?:\/uploads\/|https?:\/\/)[^'"()\s<>]+|\/games\/\d+\/(?:share|square)\.png(?:\?v=[\w-]+)?)$/.test(v) ? v : '';
}

function relTime(iso) {
  if (!iso) return '';
  const t = new Date(iso.includes('T') || iso.includes(' ') ? iso.replace(' ', 'T') + (iso.endsWith('Z') ? '' : 'Z') : iso + 'T12:00:00Z');
  const diff = (Date.now() - t.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return fmtDate(iso.slice(0, 10), 'medium');
}

// Captain / alternate captain / affiliate / suspended badges for a roster row ({ letter, status, susp } or { letter, rstatus }).
// Returns trusted HTML (fixed strings only).
function desig(r) {
  if (!r) return '';
  const st = r.rstatus !== undefined ? r.rstatus : r.status;
  let h = '';
  if (r.letter === 'C') h += ' <span class="desig c" title="Captain">C</span>';
  else if (r.letter === 'A') h += ' <span class="desig a" title="Alternate captain">A</span>';
  if (st === 'AP') h += ' <span class="desig ap" title="Affiliate player">AP</span>';
  if (r.susp) h += ' <span class="desig susp" title="Suspended">SUSP</span>';
  return h;
}
function desigName(r) {
  if (!r) return '';
  const st = r.rstatus !== undefined ? r.rstatus : r.status;
  const out = [];
  if (r.letter === 'C') out.push('Captain');
  else if (r.letter === 'A') out.push('Alternate Captain');
  if (st === 'AP') out.push('Affiliate Player');
  return out.join(' · ');
}
// time on ice: seconds -> "18:32"; null-safe
// a moment (ms) as the league's clock and calendar show it: { date: 'YYYY-MM-DD', time: 'HH:MM' }
function localParts(ms, tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  } catch {
    const d = new Date(ms).toISOString();
    return { date: d.slice(0, 10), time: d.slice(11, 16) };
  }
}
// a moment, in the league's time zone: "Fri, Dec 5, 2026, 9:47 PM"
function fmtStamp(ms, tz) {
  if (!ms) return '';
  const p = localParts(ms, tz);
  return `${fmtDate(p.date, 'medium')}, ${fmtTime(p.time)}`;
}
// how long a video runs: "2 h 31 min", "48 min"
function runtime(sec) {
  const m = Math.round((Number(sec) || 0) / 60);
  if (m < 1) return 'under a minute';
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
}
function toi(sec) { return sec == null ? '-' : mmss(Math.round(sec)); }
function plusMinus(n) { return n > 0 ? `+${n}` : String(n || 0); }

module.exports = {
  desig, desigName, toi, plusMinus,
  parseISO, toISO, addDays, dayOfWeek, todayISO, nowLocal, nowMinutes, fmtDate, fmtTime, mmss, parseMMSS,
  periodLabel, periodLengthSec, clockRemaining, statusText, pct, num, age, slugify, teamName, ordinal,
  posName, isGoalie, initials, safeColor, contrastText, relTime, safeUrl, zonedEpoch, POSITIONS, DAYS, MONTHS, runtime, localParts, fmtStamp,
};
