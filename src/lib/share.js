'use strict';
// Score images for every game: a wide one (1200 x 630) for link previews on Facebook, X and in
// messages, and a square one (1080 x 1080) for Instagram. Drawn here from the game sheet with the
// site's own fonts (lib/gfx), no package and no outside service: the final score, the teams'
// logos and colours, the league's name and logo, and the day, the arena and the series.
//
// A team's or the league's uploaded PNG logo is used; other kinds (JPEG, GIF, WebP, SVG) get the
// logo the site draws itself (lib/logo.js), as do logos kept on another website.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { get, UPLOAD_DIR, seasonVersion } = require('../db');
const fmt = require('./format');
const { getSettings } = require('./settings');
const R = require('./gfx/raster');
const font = require('./gfx/font');
const png = require('./gfx/png');

const LAYOUT = 'score-images 1';   // change it when the drawing changes: every image is new again
const SIZES = { wide: [1200, 630], square: [1080, 1080] };
const INK = '#0b1120';

// ---------------------------------------------------------------------------
// What an image shows, from the game sheet
// ---------------------------------------------------------------------------
const upper = v => String(v == null ? '' : v).toUpperCase();
function logoFile(url) {
  // only the league's own uploads, read from its upload folder
  const m = /^\/uploads\/([\w-]+\.png)$/i.exec(String(url || ''));
  if (!m) return null;
  const file = path.join(UPLOAD_DIR, m[1]);
  try { const st = fs.statSync(file); return st.isFile() && st.size < 8 << 20 ? { file, stamp: `${st.size}:${st.mtimeMs}` } : null; } catch { return null; }
}
function teamOf(id) {
  const t = get('SELECT id, slug, city, name, abbr, primary_color, secondary_color, logo_url, arena FROM teams WHERE id = ?', id);
  if (!t) return null;
  return {
    id: t.id, city: t.city || '', name: t.name || '', abbr: upper(t.abbr || '?').slice(0, 4),
    primary: fmt.safeColor(t.primary_color), secondary: fmt.safeColor(t.secondary_color, '#ffffff'),
    logo: logoFile(t.logo_url), arena: t.arena || '',
  };
}
const recordText = (r, ties) => (!r ? '' : ties ? `${r.w}-${r.l}-${r.t}-${r.otl + r.sol}` : `${r.w}-${r.l}-${r.otl}-${r.sol}`);

function data(gameId) {
  const g = get('SELECT * FROM games WHERE id = ?', Number(gameId));
  if (!g) return null;
  const home = teamOf(g.home_team_id), away = teamOf(g.away_team_id);
  if (!home || !away) return null;
  const s = getSettings();
  const recap = require('./recap');
  const f = g.status === 'final' ? recap.facts(g.id) : null;
  const played = g.status === 'final' || g.status === 'live';

  let status;
  if (g.status === 'final') status = upper(fmt.statusText(g));
  else if (g.status === 'live') status = g.intermission ? `END OF ${upper(fmt.periodLabel(g.period, g.game_type) || '1st')}` : `LIVE · ${upper(fmt.periodLabel(g.period, g.game_type) || '1st')}`;
  else if (g.status === 'postponed' || g.status === 'cancelled') status = upper(g.status);
  else status = '';

  let records = null;
  if (g.game_type === 'regular') {
    const rh = f ? f.records.home : recap.recordThrough(g, home.id), ra = f ? f.records.away : recap.recordThrough(g, away.id);
    const ties = rh.t > 0 || ra.t > 0;
    records = { home: recordText(rh, ties), away: recordText(ra, ties) };
  }
  // the round and the series: "SEMIFINALS · GAME 3", "MINERS LEAD SERIES 3-2"
  let round = '', series = '';
  if (g.game_type === 'playoff') {
    const n = String(g.game_number || '').replace(/\D/g, '');
    round = upper([g.series_label || 'Playoffs', n && `Game ${n}`].filter(Boolean).join(' · '));
    const sr = recap.seriesThrough(g);
    if (sr && (sr.home || sr.away)) {
      const lead = sr.home > sr.away ? home : away, hi = Math.max(sr.home, sr.away), lo = Math.min(sr.home, sr.away);
      if (sr.home === sr.away) series = `SERIES TIED ${hi}-${lo}`;
      else if (hi >= sr.need) series = `${upper(lead.name || lead.city)} WIN SERIES ${hi}-${lo}`;
      else series = `${upper(lead.name || lead.city)} LEAD SERIES ${hi}-${lo}`;
    }
  } else if (g.game_type !== 'regular') round = upper(g.game_type);

  const stars = f ? f.stars.map(x => {
    const gl = f.goalies.find(r => r.player && x.player && r.player.id === x.player.id);
    const line = gl && !x.g && !x.a ? `${gl.sv} SAVES` : [x.g && `${x.g}G`, x.a && `${x.a}A`].filter(Boolean).join(' ') || '';
    const t = x.side === 'home' ? home : x.side === 'away' ? away : null;
    return { rank: x.rank, name: upper(x.player ? x.player.name : ''), line: [t && t.abbr, line].filter(Boolean).join(' · ') };
  }) : [];
  const site = /^https?:\/\/([^/\s]+)/i.exec(s.site_url || '');
  return {
    id: g.id, status, live: g.status === 'live', final: g.status === 'final', played,
    scheduled: g.status === 'scheduled' ? { time: g.time ? upper(fmt.fmtTime(g.time)) : 'TIME TBA', day: upper(fmt.fmtDate(g.date, 'medium')) } : null,
    date: upper(fmt.fmtDate(g.date, 'medium')),
    venue: upper(g.venue || home.arena || ''), attendance: f && f.attendance ? Number(f.attendance).toLocaleString('en-US') : '',
    home: { ...home, score: played ? g.home_score : null, record: records ? records.home : '' },
    away: { ...away, score: played ? g.away_score : null, record: records ? records.away : '' },
    winner: g.status === 'final' && g.home_score !== g.away_score ? (g.home_score > g.away_score ? 'home' : 'away') : null,
    round, series, stars,
    shots: f && (f.shots.home || f.shots.away) ? { home: f.shots.home, away: f.shots.away } : null,
    league: { name: upper(s.league_name || ''), short: upper(s.league_short || 'JHL').slice(0, 5), primary: fmt.safeColor(s.primary_color), accent: fmt.safeColor(s.accent_color, '#c8102e'), logo: logoFile(s.logo_url) },
    site: site ? site[1].replace(/^www\./i, '') : '',
  };
}

// The image's version: anything drawn changes it. Worked out again only after the season's data
// changes (db.seasonVersion), so asking costs almost nothing.
const memo = new Map();
function current(gameId) {
  const id = Number(gameId);
  const g = Number.isInteger(id) && id > 0 ? get('SELECT id, season_id FROM games WHERE id = ?', id) : null;
  if (!g) return null;
  const sv = seasonVersion(g.season_id);
  const m = memo.get(id);
  if (m && m.sv === sv) return m;
  const d = data(id);
  if (!d) return null;
  const out = { sv, d, version: crypto.createHash('sha1').update(LAYOUT + JSON.stringify(d)).digest('hex').slice(0, 12) };
  memo.delete(id);
  memo.set(id, out);
  if (memo.size > 400) memo.delete(memo.keys().next().value);
  return out;
}
const version = gameId => { const c = current(gameId); return c ? c.version : null; };
// the address of a game's image, with its version (so a changed image is fetched again)
function url(gameId, kind = 'wide') {
  const v = version(gameId);
  return v ? `/games/${Number(gameId)}/${kind === 'square' ? 'square' : 'share'}.png?v=${v}` : '';
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
function text(c, str, x, y, { weight = 700, size = 32, color = '#fff', align = 'left', spacing = 0, max = 0, alpha = 1, shadow = null } = {}) {
  const fc = font.face(weight);
  let s = String(str || ''), sz = size, w = R.measure(fc, s, sz, spacing);
  if (!s) return { w: 0, size };
  if (max && w > max) { sz = Math.max(size * 0.62, (size * max) / w); w = R.measure(fc, s, sz, spacing); }
  if (max && w > max) {   // still too long at the smallest size: cut it short
    while (s.length > 1 && R.measure(fc, `${s}…`, sz, spacing) > max) s = s.slice(0, -1);
    s = `${s.trimEnd()}…`;
    w = R.measure(fc, s, sz, spacing);
  }
  const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  const t = R.textPath(fc, s, x0, y, sz, spacing);
  if (shadow) c.shadow(c.mask(t.path), shadow);
  c.fill(t.path, color, alpha);
  return { w, size: sz };
}

// Logos, drawn once into their own transparent picture
const logoCache = new Map();
function remember(key, make) {
  if (logoCache.has(key)) { const v = logoCache.get(key); logoCache.delete(key); logoCache.set(key, v); return v; }
  const v = make();
  logoCache.set(key, v);
  if (logoCache.size > 60) logoCache.delete(logoCache.keys().next().value);
  return v;
}
// an uploaded PNG with its empty border cut off, or null when it can't be read
function picture(lf) {
  if (!lf) return null;
  return remember(`png:${lf.file}:${lf.stamp}`, () => {
    try {
      const img = png.decode(fs.readFileSync(lf.file), { maxPixels: 2048 * 2048 });
      let x0 = img.w, y0 = img.h, x1 = -1, y1 = -1;
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) if (img.data[4 * (y * img.w + x) + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      if (x1 < 0) return null;
      const w = x1 - x0 + 1, h = y1 - y0 + 1, data = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) img.data.copy(data, y * w * 4, 4 * ((y + y0) * img.w + x0), 4 * ((y + y0) * img.w + x1 + 1));
      return { w, h, data };
    } catch { return null; }
  });
}

// the site's own team logo (logo.js teamLogoSvg), drawn at a height in pixels
const SHIELD = 'M50 3 L95 17 V54 C95 82 75 100 50 109 C25 100 5 82 5 54 V17 Z';
const SHIELD_IN = 'M50 15 L84 26 V54 C84 75 69 89 50 96 C31 89 16 75 16 54 V26 Z';
function shield(t, height) {
  return remember(`shield:${t.abbr}:${t.primary}:${t.secondary}:${height}`, () => {
    const k = height / 112, c = new R.Canvas(Math.ceil(100 * k), Math.ceil(height));
    const tf = (x, y) => [x * k, y * k];
    const outer = new R.Path().svg(SHIELD, tf);
    c.fill(outer, t.primary);
    c.stroke(outer, t.secondary, 6 * k);
    c.fill(outer, R.linear(0, 3 * k, 0, 109 * k, [[0, R.color('#fff', 0.22)], [0.55, R.color('#fff', 0)]]));
    c.stroke(new R.Path().svg(SHIELD_IN, tf), t.secondary, 2 * k, { alpha: 0.5 });
    c.stroke(new R.Path().svg('M26 32 H74', tf), t.secondary, 3 * k, { cap: 'round', alpha: 0.8 });
    const ink = R.contrast(t.primary, t.secondary) >= 2.2 ? t.secondary : fmt.contrastText(t.primary);
    const fs0 = t.abbr.length > 3 ? 27 : t.abbr.length === 3 ? 33 : 40;
    text(c, t.abbr, 50 * k, (fs0 > 35 ? 73 : 70) * k, { weight: 800, size: fs0 * k, color: ink, align: 'center', spacing: 1 * k });
    c.stroke(new R.Path().svg('M40 86 L50 80 L60 86', tf), t.secondary, 3 * k, { cap: 'round', alpha: 0.8 });
    return { w: c.w, h: c.h, data: c.data };
  });
}
// the site's own league logo (logo.js leagueLogoSvg)
function leagueBadge(L, size) {
  return remember(`league:${L.short}:${L.primary}:${L.accent}:${size}`, () => {
    const k = size / 100, c = new R.Canvas(Math.ceil(size), Math.ceil(size));
    const tf = (x, y) => [x * k, y * k];
    const ring = new R.Path().circle(50 * k, 50 * k, 47 * k);
    c.fill(ring, L.primary);
    c.stroke(ring, '#fff', 4 * k);
    c.stroke(new R.Path().circle(50 * k, 50 * k, 39 * k), L.accent, 3 * k);
    c.stroke(new R.Path().svg('M22 64 Q50 74 78 64', tf), '#fff', 2.5 * k, { alpha: 0.6 });
    c.stroke(new R.Path().svg('M30 30 L50 22 L70 30', tf), L.accent, 4 * k, { cap: 'round' });
    const fs0 = L.short.length > 4 ? 22 : L.short.length > 3 ? 26 : 30;
    text(c, L.short, 50 * k, (50 + fs0 / 3) * k, { weight: 800, size: fs0 * k, align: 'center', spacing: 1 * k });
    return { w: c.w, h: c.h, data: c.data };
  });
}
// a logo fitted into a box, centred on (cx, cy), with a soft shadow under it
function logo(c, img, cx, cy, boxW, boxH, shadow = true) {
  if (!img) return;
  const s = Math.min(boxW / img.w, boxH / img.h), w = Math.round(img.w * s), h = Math.round(img.h * s);
  const x = Math.round(cx - w / 2), y = Math.round(cy - h / 2);
  const scaled = img.w === w && img.h === h ? img : R.resample(img, w, h);
  if (shadow) {
    const a = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) a[i] = scaled.data[4 * i + 3] / 255;
    c.shadow({ x0: x, y0: y, w, h, a }, { dy: Math.round(h * 0.04), blur: Math.max(4, h * 0.05), alpha: 0.38 });
  }
  c.image(scaled, x, y, w, h);
}
const teamLogo = (t, height) => picture(t.logo) || shield(t, height);
const leagueLogo = (L, size) => picture(L.logo) || leagueBadge(L, size);

// A team's colour behind it: its main colour, or its second one when both teams' main colours
// are nearly the same (navy against navy)
function panels(d) {
  const near = (a, b) => { const x = R.color(a), y = R.color(b); return Math.hypot(x.r - y.r, x.g - y.g, x.b - y.b) < 70; };
  let away = d.away.primary;
  if (near(away, d.home.primary) && !near(d.away.secondary, d.home.primary)) away = d.away.secondary;
  const ink = col => fmt.contrastText(col);
  return { home: d.home.primary, away, inkHome: ink(d.home.primary), inkAway: ink(away) };
}
const shade = (col, top = 0.1, bottom = 0.32) => [[0, R.mix(col, '#ffffff', top)], [1, R.mix(col, '#000000', bottom)]];

function star(c, cx, cy, r, col) {
  const p = [];
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r; p.push(cx + rr * Math.cos(a), cy + rr * Math.sin(a)); }
  c.fill(new R.Path().poly(p), col);
}

// the top band: the league's logo and name, and the day or the round on the right
function band(c, d, { h, logoSize, nameSize, sideSize, pad }) {
  c.fill(new R.Path().rect(0, 0, c.w, h), INK);
  const L = leagueLogo(d.league, logoSize);
  logo(c, L, pad + logoSize / 2, h / 2, logoSize, logoSize, false);
  const right = d.round || d.date;
  const rw = text(c, right, c.w - pad, h / 2 + sideSize * 0.36, { weight: 600, size: sideSize, color: '#fff', alpha: 0.78, align: 'right', spacing: 1 }).w;
  text(c, d.league.name, pad + logoSize + 18, h / 2 + nameSize * 0.36, { weight: 700, size: nameSize, spacing: 1, max: c.w - 2 * pad - logoSize - 18 - rw - 40 });
}

function chip(c, label, cx, cy, size) {
  const fc = font.face(800), w = R.measure(fc, label, size, 1.5) + size * 1.1, h = size * 1.55;
  const box = new R.Path().roundRect(cx - w / 2, cy - h / 2, w, h, size * 0.22);
  c.shadow(c.mask(box), { dy: 6, blur: 10, alpha: 0.3 });
  c.fill(box, '#ffffff');
  text(c, label, cx, cy + size * 0.36, { weight: 800, size, color: INK, align: 'center', spacing: 1.5 });
}

// 1200 x 630: the two teams side by side, split on a slant, the score in the middle
function wide(d) {
  const [W, H] = SIZES.wide, c = new R.Canvas(W, H, INK);
  const top = 92, foot = 56, yb = H - foot, sx0 = 650, sx1 = 550;   // the slant: from (650, top) to (550, yb)
  const P = panels(d);
  c.fill(new R.Path().poly([0, top, sx0, top, sx1, yb, 0, yb]), R.linear(0, top, 0, yb, shade(P.away)));
  c.fill(new R.Path().poly([sx0, top, W, top, W, yb, sx1, yb]), R.linear(0, top, 0, yb, shade(P.home)));
  c.fill(new R.Path().poly([sx0 - 5, top, sx0 + 5, top, sx1 + 5, yb, sx1 - 5, yb]), '#ffffff', 0.9);
  band(c, d, { h: top, logoSize: 58, nameSize: 32, sideSize: 26, pad: 38 });

  const side = (t, ink, cx) => {
    logo(c, teamLogo(t, 230), cx, top + 152, 230, 200);
    text(c, upper(t.city), cx, top + 312, { weight: 600, size: 28, color: ink, alpha: 0.85, align: 'center', spacing: 1.5, max: 330 });
    text(c, upper(t.name || t.city), cx, top + 366, { weight: 800, size: 54, color: ink, align: 'center', spacing: 0.5, max: 340 });
    if (t.record) text(c, t.record, cx, top + 408, { weight: 600, size: 26, color: ink, alpha: 0.75, align: 'center', spacing: 1 });
  };
  side(d.away, P.inkAway, 200);
  side(d.home, P.inkHome, W - 200);

  if (d.played) {
    const score = (t, ink, cx, who) => text(c, String(t.score), cx, top + 318, { weight: 800, size: 250, color: ink, align: 'center', alpha: d.winner && d.winner !== who ? 0.55 : 1, shadow: { dy: 6, blur: 10, alpha: 0.28 } });
    score(d.away, P.inkAway, 452, 'away');
    score(d.home, P.inkHome, W - 452, 'home');
  } else if (d.scheduled) {
    const box = new R.Path().roundRect(W / 2 - 150, top + 150, 300, 150, 14);
    c.shadow(c.mask(box), { dy: 8, blur: 14, alpha: 0.35 });
    c.fill(box, INK, 0.94);
    text(c, d.scheduled.time, W / 2, top + 232, { weight: 800, size: 64, align: 'center', spacing: 1, max: 270 });
    text(c, d.scheduled.day, W / 2, top + 274, { weight: 600, size: 26, align: 'center', alpha: 0.8, spacing: 1, max: 270 });
  }
  if (d.status) chip(c, d.status, sx0 - 6, top, 34);

  // the foot: the arena, and the series (or the league's web address)
  c.fill(new R.Path().rect(0, yb, W, foot), INK);
  const where = [d.venue, d.attendance && `ATTENDANCE ${d.attendance}`].filter(Boolean).join(' · ');
  const right = d.series || d.site;
  const rw = right ? text(c, right, W - 38, yb + 37, { weight: d.series ? 700 : 600, size: 24, alpha: d.series ? 1 : 0.7, align: 'right', spacing: 1 }).w : 0;
  text(c, where, 38, yb + 37, { weight: 600, size: 24, alpha: 0.78, spacing: 1, max: W - 76 - rw - 40 });
  return c;
}

// 1080 x 1080: a scoreboard, one row a team, the three stars under it
function square(d) {
  const [W, H] = SIZES.square, c = new R.Canvas(W, H, INK);
  const P = panels(d);
  c.fill(new R.Path().rect(0, 0, W, H), R.radial(W / 2, 330, 900, [[0, '#16213a'], [1, INK]]));
  band(c, d, { h: 116, logoSize: 72, nameSize: 38, sideSize: 30, pad: 44 });

  // without the three stars (or the shots) under the rows, everything sits lower, in the middle
  const dy = d.stars.length || d.shots ? 0 : 64;
  const head = d.status || (d.scheduled ? d.scheduled.time : '');
  text(c, head, W / 2, 238 + dy, { weight: 800, size: 92, align: 'center', spacing: 3, max: W - 120 });
  if (d.scheduled) text(c, d.scheduled.day, W / 2, 284 + dy, { weight: 600, size: 30, align: 'center', alpha: 0.8, spacing: 1.5 });

  const row = (t, col, ink, y, who) => {
    const h = 232, slant = 22;
    c.fill(new R.Path().poly([0, y + slant, W, y, W, y + h - slant, 0, y + h]), R.linear(0, y, 0, y + h, shade(col, 0.08, 0.3)));
    const cy = y + h / 2;
    logo(c, teamLogo(t, 200), 150, cy, 190, 180);
    const scoreW = t.score == null ? 0 : text(c, String(t.score), W - 54, cy + 84, { weight: 800, size: 236, color: ink, align: 'right', alpha: d.winner && d.winner !== who ? 0.55 : 1, shadow: { dy: 6, blur: 10, alpha: 0.28 } }).w;
    const max = W - 290 - 54 - scoreW - 30;
    text(c, upper(t.city), 290, cy - 34, { weight: 600, size: 32, color: ink, alpha: 0.85, spacing: 1.5, max });
    text(c, upper(t.name || t.city), 290, cy + 32, { weight: 800, size: 68, color: ink, spacing: 0.5, max });
    if (t.record) text(c, t.record, 290, cy + 76, { weight: 600, size: 30, color: ink, alpha: 0.75, spacing: 1 });
  };
  row(d.away, P.away, P.inkAway, 330 + dy, 'away');
  row(d.home, P.home, P.inkHome, 580 + dy, 'home');

  // the three stars, or the series, or the shots
  const y0 = 856;
  if (d.stars.length) {
    const colW = W / 3;
    d.stars.slice(0, 3).forEach((x, i) => {
      const cx = colW * i + colW / 2;
      const label = ['FIRST STAR', 'SECOND STAR', 'THIRD STAR'][x.rank - 1] || '';
      const lw = R.measure(font.face(700), label, 24, 2), x0 = cx - (lw + 28) / 2;
      star(c, x0 + 10, y0 - 9, 10, '#f5c542');
      text(c, label, x0 + 28, y0, { weight: 700, size: 24, color: '#f5c542', spacing: 2 });
      text(c, x.name, cx, y0 + 46, { weight: 800, size: 40, align: 'center', spacing: 0.5, max: colW - 40 });
      if (x.line) text(c, x.line, cx, y0 + 82, { weight: 600, size: 26, align: 'center', alpha: 0.72, spacing: 1, max: colW - 40 });
    });
  } else if (d.shots) {
    text(c, `SHOTS ON GOAL  ${d.away.abbr} ${d.shots.away} · ${d.home.abbr} ${d.shots.home}`, W / 2, y0 + 40, { weight: 700, size: 34, align: 'center', spacing: 1.5, alpha: 0.9 });
  }

  const foot = 84, yb = H - foot;
  c.fill(new R.Path().rect(0, yb, W, foot), '#060a14');
  const where = [d.venue, d.attendance && `ATTENDANCE ${d.attendance}`].filter(Boolean).join(' · ') || d.date;
  const right = d.series || d.site;
  const rw = right ? text(c, right, W - 44, yb + 52, { weight: d.series ? 700 : 600, size: 28, alpha: d.series ? 1 : 0.7, align: 'right', spacing: 1 }).w : 0;
  text(c, where, 44, yb + 52, { weight: 600, size: 28, alpha: 0.78, spacing: 1, max: W - 88 - rw - 40 });
  return c;
}

// ---------------------------------------------------------------------------
// The PNG for a game, kept in memory by version (the latest 80 images, about 12 MB). Drawing one
// takes a fifth of a second of the server's time: allow() may say no to drawing more just now.
// ---------------------------------------------------------------------------
const made = new Map();
function image(gameId, kind = 'wide', allow = null) {
  const k = kind === 'square' ? 'square' : 'wide';
  const cur = current(gameId);
  if (!cur) return null;
  const key = `${k}:${cur.d.id}:${cur.version}`;
  let buf = made.get(key);
  if (buf) { made.delete(key); made.set(key, buf); return { buf, version: cur.version }; }
  if (allow && !allow()) return { busy: true, version: cur.version };
  const c = k === 'square' ? square(cur.d) : wide(cur.d);
  buf = png.encode(c.w, c.h, c.data, { level: 7 });
  made.set(key, buf);
  if (made.size > 80) made.delete(made.keys().next().value);
  return { buf, version: cur.version };
}

// new images drawn for one internet address, and for everyone (four times that), in a minute: enough
// for a news page full of recaps, not for someone asking for every game in turn
const { limiter } = require('./accounts');
const PER_MINUTE = Math.max(1, Math.floor(Number(process.env.SHARE_IMAGES_PER_MINUTE)) || 40);
const perAddress = limiter(60000, PER_MINUTE), overall = limiter(60000, PER_MINUTE * 4);

// GET /games/:id/share.png and /games/:id/square.png (on the league site and the team sites)
function serve(kind) {
  return (req, res, next) => {
    let out;
    try { out = image(req.params.id, kind, () => perAddress.take(req.ip || '-') && overall.take('all')); } catch (e) { return next(e); }
    if (!out) return next();
    if (out.busy) { res.set({ 'Retry-After': '30', 'Cache-Control': 'no-store' }); return res.status(503).type('text/plain').send('Busy drawing score images. Try again in a moment.'); }
    const etag = `"${kind}-${out.version}"`;
    // the address names the version: the image can be kept for good. Without it (or an old one),
    // a few minutes, so a changed score is seen.
    res.set({
      'Content-Type': 'image/png', ETag: etag,
      'Cache-Control': req.query.v === out.version ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      'Content-Disposition': `inline; filename="game-${Number(req.params.id)}${kind === 'square' ? '-square' : ''}.png"`,
    });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.end(out.buf);
  };
}

module.exports = { data, version, url, image, serve, SIZES, _clear: () => { memo.clear(); made.clear(); logoCache.clear(); perAddress.clear(); overall.clear(); } };
