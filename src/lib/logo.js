'use strict';
// Generated SVG logos so every team/league looks sharp before real artwork is uploaded.
const crypto = require('crypto');
const { safeColor, contrastText } = require('./format');

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function lum(hex) {
  const c = safeColor(hex).slice(1);
  const f = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  const ch = i => { const v = parseInt(f.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
}
function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

function teamLogoSvg(team) {
  const p = safeColor(team.primary_color);
  const s = safeColor(team.secondary_color, '#ffffff');
  const text = contrast(p, s) >= 2.2 ? s : contrastText(p);
  const abbr = esc(String(team.abbr || '?').toUpperCase().slice(0, 4));
  const fs = abbr.length > 3 ? 27 : abbr.length === 3 ? 33 : 40;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 112" role="img" aria-label="${esc(team.city + ' ' + team.name)} logo">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>
<path d="M50 3 L95 17 V54 C95 82 75 100 50 109 C25 100 5 82 5 54 V17 Z" fill="${p}" stroke="${s}" stroke-width="6" stroke-linejoin="round"/>
<path d="M50 3 L95 17 V54 C95 82 75 100 50 109 C25 100 5 82 5 54 V17 Z" fill="url(#g)"/>
<path d="M50 15 L84 26 V54 C84 75 69 89 50 96 C31 89 16 75 16 54 V26 Z" fill="none" stroke="${s}" stroke-opacity=".5" stroke-width="2"/>
<path d="M26 32 H74" stroke="${s}" stroke-width="3" stroke-linecap="round" stroke-opacity=".8"/>
<text x="50" y="${fs > 35 ? 73 : 70}" text-anchor="middle" font-family="'Barlow Condensed','Arial Narrow','Impact',sans-serif" font-weight="800" font-size="${fs}" fill="${text}" letter-spacing="1">${abbr}</text>
<path d="M40 86 L50 80 L60 86" fill="none" stroke="${s}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" stroke-opacity=".8"/>
</svg>`;
}

function leagueLogoSvg(settings) {
  const p = safeColor(settings.primary_color);
  const a = safeColor(settings.accent_color, '#c8102e');
  const short = esc(String(settings.league_short || 'JHL').toUpperCase().slice(0, 5));
  const fs = short.length > 4 ? 22 : short.length > 3 ? 26 : 30;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="${esc(settings.league_name)} logo">
<circle cx="50" cy="50" r="47" fill="${p}" stroke="#fff" stroke-width="4"/>
<circle cx="50" cy="50" r="39" fill="none" stroke="${a}" stroke-width="3"/>
<path d="M22 64 Q50 74 78 64" stroke="#fff" stroke-width="2.5" fill="none" stroke-opacity=".6"/>
<path d="M30 30 L50 22 L70 30" stroke="${a}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
<text x="50" y="${50 + fs / 3}" text-anchor="middle" font-family="'Barlow Condensed','Arial Narrow','Impact',sans-serif" font-weight="800" font-size="${fs}" fill="#fff" letter-spacing="1">${short}</text>
</svg>`;
}

function logoVersion(team) {
  return crypto.createHash('md5').update(`${team.abbr}|${team.primary_color}|${team.secondary_color}|${team.city}|${team.name}`).digest('hex').slice(0, 8);
}

function teamLogoUrl(team) {
  if (!team) return '/static/img/blank.svg';
  if (team.logo_url) return team.logo_url;
  return `/logo/${team.slug}.svg?v=${logoVersion(team)}`;
}

function leagueLogoUrl(settings) {
  if (settings.logo_url) return settings.logo_url;
  const v = crypto.createHash('md5').update(`${settings.league_short}|${settings.primary_color}|${settings.accent_color}`).digest('hex').slice(0, 8);
  return `/logo/league.svg?v=${v}`;
}

module.exports = { teamLogoSvg, leagueLogoSvg, teamLogoUrl, leagueLogoUrl };
