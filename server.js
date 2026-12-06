'use strict';
const path = require('path');
const express = require('express');
const compression = require('compression');

const { UPLOAD_DIR } = require('./src/db');
const { getSettings, currentSeason, allSeasons } = require('./src/lib/settings');
const fmt = require('./src/lib/format');
const md = require('./src/lib/markdown');
const { teamLogoUrl, leagueLogoUrl } = require('./src/lib/logo');
const { loadUser, sameOrigin, parseCookies, isStaff } = require('./src/lib/auth');
const stats = require('./src/lib/stats');
const video = require('./src/lib/video');
const passes = require('./src/lib/passes');
const clinch = require('./src/lib/clinch');
const notify = require('./src/lib/notify');
require('./src/lib/recap');   // a recap story for every game that goes final (Settings on the News page)
const alerts = require('./src/routes/alerts');
const { get } = require('./src/db');
const seed = require('./src/seed');

// First run: create a demo league (or a blank one when DEMO_DATA=false).
if (seed.isEmpty()) {
  if (String(process.env.DEMO_DATA).toLowerCase() === 'false') {
    const r = seed.seedBlank();
    console.log(`Created blank league. Admin login: ${r.email} / ${r.password}`);
  } else {
    const r = seed.seedDemo();
    console.log('Seeded demo league. Logins:');
    for (const [e, p, role] of r.users) console.log(`  ${role}: ${e} / ${p}`);
  }
}
// Going live: REMOVE_DEMO_DATA=1 on the server removes the demo league, once (seed.removeDemo),
// keeping the league office's accounts. A copy of the database from before is kept in the backups.
if (/^(1|true|yes)$/i.test(String(process.env.REMOVE_DEMO_DATA || '').trim())) {
  const r = seed.removeDemo();
  for (const line of seed.removalLines(r)) console.log(line);
  if (!r) console.log('REMOVE_DEMO_DATA can come off the server.');
}

const app = express();
// one proxy (Railway's) sits in front: the address it saw is the visitor's, and earlier
// X-Forwarded-For entries, which anyone can send, are ignored
const hops = Number.parseInt(process.env.TRUST_PROXY_HOPS, 10);
app.set('trust proxy', Number.isInteger(hops) && hops >= 0 ? hops : 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// templates are compiled once and kept in memory; `npm run dev` (node --watch) reads them fresh
// every time, so an edited page shows on the next reload
app.set('view cache', process.env.NODE_ENV !== 'development' && !process.env.WATCH_REPORT_DEPENDENCIES);
app.disable('x-powered-by');

// pages, styles and data go out compressed (about a fifth of the size). Live updates are
// sent as they happen, so they never are: a compressor would hold them back.
app.use(compression({
  filter: (req, res) => !String(res.getHeader('Content-Type') || '').startsWith('text/event-stream') && compression.filter(req, res),
}));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // only the widgets are meant to be shown inside other sites
  if (!req.path.startsWith('/embed/')) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  }
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

// Pages link to /static files with a hash of the file (?v=...), so a new release is loaded at
// once: those URLs never change content and can be cached for good.
const assetHashes = new Map();
app.locals.asset = p => {
  if (!assetHashes.has(p)) {
    let h = '';
    try { h = require('crypto').createHash('sha1').update(require('fs').readFileSync(path.join(__dirname, 'public', p.replace(/^\/static\//, '')))).digest('hex').slice(0, 10); } catch { /* missing file: plain URL */ }
    assetHashes.set(p, h);
  }
  return assetHashes.get(p) ? `${p}?v=${assetHashes.get(p)}` : p;
};
app.use('/static', (req, res, next) => {
  res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
  next();
}, express.static(path.join(__dirname, 'public'), { cacheControl: false }));
// uploaded images (an SVG among them) can't run scripts even when opened on their own
app.use('/uploads', (req, res, next) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
  next();
}, express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.get('/favicon.ico', (req, res) => res.redirect(leagueLogoUrl(getSettings())));
app.get('/healthz', (req, res) => res.json({ ok: true }));
// the video service's notices (a replay is ready): signed, so read as sent, before anything else
app.post('/hooks/video', express.raw({ type: () => true, limit: '256kb' }), video.webhook);
// the payment service's notices (a pass was paid for, renewed or refunded), the same way
app.post('/hooks/stripe', express.raw({ type: () => true, limit: '512kb' }), passes.webhook);
// a mail app's "unsubscribe" button for alert emails posts from anywhere: the link is signed
app.post('/alerts/off', express.urlencoded({ extended: false, limit: '16kb' }), alerts.oneClick);

// Team websites on their own domain or subdomain (e.g. stallions.example.com).
function teamByHost(host) {
  return stats.memo(`host:${host}`, () => {
    const s = getSettings();
    const h = host.replace(/^www\./, '');
    const t = get('SELECT * FROM teams WHERE lower(custom_domain) = ? OR lower(custom_domain) = ?', h, `www.${h}`);
    if (t) return t;
    if (s.base_domain && h.endsWith('.' + s.base_domain.toLowerCase())) {
      const sub = h.slice(0, -(s.base_domain.length + 1));
      return get("SELECT * FROM teams WHERE slug = ? OR lower(abbr) = ? OR lower(replace(name, ' ', '')) = ? ORDER BY active DESC LIMIT 1", sub, sub, sub) || null;
    }
    return null;
  });
}
app.use((req, res, next) => {
  const host = (req.hostname || '').toLowerCase();
  if (!host || /^(localhost|127\.|\[::1\])/.test(host)) return next();
  const team = teamByHost(host);
  if (team && !/^\/(static|uploads|api|logo|embed|admin|login|logout|signup|forgot|reset|account|passes|sites|healthz|hooks|push|alerts|sw\.js)(\/|$)/.test(req.path)) {
    req.teamHost = team;
    req.url = `/sites/${team.slug}${req.url === '/' ? '' : req.url}`;
  }
  next();
});

app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(loadUser);
app.use(sameOrigin);
app.use(require('./src/lib/history').track);   // what a league office user saves goes in the change history

app.use((req, res, next) => {
  const s = getSettings();
  const seasons = allSeasons();
  let season = currentSeason();
  if (req.query.season) season = seasons.find(x => String(x.id) === String(req.query.season)) || season;
  // absolute addresses, for link previews and search engines: the league's own address when it has
  // one (Settings: Site URL), so the site isn't listed under two domains; a team's domain is its own
  const own = !req.teamHost && /^https?:\/\/[^/\s]+/i.test(s.site_url || '') ? s.site_url.replace(/\/+$/, '') : '';
  const origin = own || `${req.protocol}://${req.get('host')}`;
  const abs = u => (!u ? '' : /^https?:\/\//i.test(u) ? u : origin + (u.startsWith('/') ? '' : '/') + u);
  Object.assign(res.locals, {
    origin, abs, pageUrl: origin + req.originalUrl, raster: u => /\.(png|jpe?g|webp|gif)(\?|$)/i.test(u || ''),
    s, fmt, md, seasons, season, currentSeasonId: currentSeason() && currentSeason().id,
    teamLogo: teamLogoUrl, leagueLogo: leagueLogoUrl(s),
    today: fmt.todayISO(s.timezone), path: req.path, query: req.query,
    navTeams: stats.teamsMap().rows.filter(t => t.active),
    L: '', LG: '', ticker: () => [], isStaffUser: isStaff(req.user), videoNav: video.enabled(),
    clinchMarks: sid => clinch.marks(sid),   // clinched and eliminated, for the standings tables
    clinchKey: sid => clinch.legend(clinch.marks(sid)),   // what the marks shown mean: [[letter, meaning]]
    title: '', msg: '', err: '',
  });
  // a message left by the last change (see back() in the admin routes), shown once
  const flash = parseCookies(req.headers.cookie).hw_flash;
  if (flash && req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/admin/api/')) {
    res.locals[flash[0] === 'e' ? 'err' : 'msg'] = flash.slice(1);
    res.append('Set-Cookie', 'hw_flash=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  }
  next();
});

app.use('/api', require('./src/routes/api'));
app.use('/embed', require('./src/routes/embed'));
app.use('/admin', require('./src/routes/admin'));
app.use('/sites/:slug', require('./src/routes/teamsite'));
app.use('/', require('./src/routes/auth'));
app.use('/', alerts);
app.use('/', require('./src/routes/account'));
app.use('/', require('./src/routes/passes'));
app.use('/', require('./src/routes/public-moves'));
app.use('/', require('./src/routes/public'));

app.use((req, res) => {
  res.status(404).render('public/error', { title: 'Page not found', code: 404, message: "We couldn't find that page. It may have moved, or the game may have been rescheduled." });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE') Object.assign(err, { status: 413, message: 'That file is too big. Pick a smaller one.' });
  const code = err.status || err.statusCode || 500;
  if (code >= 500) console.error(err);
  if (req.path.startsWith('/api/') || req.path.startsWith('/admin/api/') || (req.headers.accept || '').includes('application/json')) {
    return res.status(code).json({ error: code >= 500 ? 'Server error' : err.message });
  }
  const message = code >= 500 ? 'An unexpected error occurred. Try again, and if it keeps happening, tell the league office what you were doing.' : err.message;
  // in the league office, the error keeps the office's menu and a way back
  if (isStaff(req.user) && req.path.startsWith('/admin')) {
    const u = req.user;
    let backUrl = null;
    try { const r = new URL(req.get('Referer') || '', `${req.protocol}://${req.get('host')}`); if (r.host === req.get('host') && r.pathname.startsWith('/admin') && r.pathname !== req.path) backUrl = r.pathname + r.search; } catch { /* none */ }
    Object.assign(res.locals, { u, isAdmin: u.role === 'admin', myTeam: u.team_id ? stats.teamsMap().map.get(u.team_id) || null : null, tradeBadge: 0, liveDraft: null, disc: { review: 0, penalties: 0, reports: 0, current: 0 }, playoffBadge: null, topActions: '' });
    return res.status(code).render('admin/error', { title: code === 403 ? 'Not allowed' : code === 404 ? 'Not found' : 'Something went wrong', code, message, back: backUrl });
  }
  res.status(code).render('public/error', { title: code === 403 ? 'Not allowed' : 'Something went wrong', code, message });
});

if (process.env.DEMO_SIMULATOR && !require('./src/lib/settings').demoMode()) {
  console.log('[simulator] not started: the demo league was removed from this site. DEMO_SIMULATOR can come off the server.');
} else if (process.env.DEMO_SIMULATOR) {
  video.ensureDemo();   // a demo league from before cameras existed gets its demo cameras
  seed.ensureOfficials();   // and from before officials, its referees, linesmen and signed game sheets
  try { seed.ensureRecaps(); } catch (e) { console.error('[demo] recaps:', e); }   // and its game recaps
  try { seed.ensureAwards(); } catch (e) { console.error('[demo] awards:', e); }   // and last season's award winners
  try { seed.ensureHistory(); } catch (e) { console.error('[demo] history:', e); }   // and a few days of changes in the change history
  require('./src/lib/simulator').start();
}

// TWO_STEP_OFF=<email> on the server: two-step sign-in off for that league office account, once
// (its phone and backup codes lost, and no other admin to turn it off). See twostep.js.
function twoStepOff() {
  try {
    const r = require('./src/lib/twostep').offFromEnv();
    if (!r) return;
    if (r.error) console.error(`[two-step] TWO_STEP_OFF: ${r.error}`);
    else if (r.stale) console.log('[two-step] TWO_STEP_OFF is still set, but two-step sign-in was set up again after it acted, so it stays on. Remove the setting.');
    else console.log(`[two-step] TWO_STEP_OFF: two-step sign-in ${r.already ? 'was already' : 'is now'} off for ${r.user.email}. Remove the setting once they have signed in.`);
  } catch (e) { console.error('[two-step]', e); }
}

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) {
  require('./src/lib/backup').start();   // a copy of the data every night, the last 7 kept
  video.start();                          // cameras on and off air, recordings becoming replays
  passes.start();                         // monthly passes at their renewal, payments on their way
  notify.start();                         // game-day emails each morning
  twoStepOff();                           // a league admin locked out of two-step sign-in
  app.listen(PORT, () => console.log(`${getSettings().league_name} running on http://localhost:${PORT}`));
}

module.exports = app;
