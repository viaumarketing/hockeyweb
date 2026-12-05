'use strict';
const path = require('path');
const express = require('express');

const { UPLOAD_DIR } = require('./src/db');
const { getSettings, currentSeason, allSeasons } = require('./src/lib/settings');
const fmt = require('./src/lib/format');
const md = require('./src/lib/markdown');
const { teamLogoUrl, leagueLogoUrl } = require('./src/lib/logo');
const { loadUser, sameOrigin } = require('./src/lib/auth');
const stats = require('./src/lib/stats');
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

const app = express();
app.set('trust proxy', true);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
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
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.get('/favicon.ico', (req, res) => res.redirect(leagueLogoUrl(getSettings())));
app.get('/healthz', (req, res) => res.json({ ok: true }));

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
  if (team && !/^\/(static|uploads|api|logo|embed|admin|login|logout|sites|healthz)(\/|$)/.test(req.path)) {
    req.teamHost = team;
    req.url = `/sites/${team.slug}${req.url === '/' ? '' : req.url}`;
  }
  next();
});

app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(loadUser);
app.use(sameOrigin);

app.use((req, res, next) => {
  const s = getSettings();
  const seasons = allSeasons();
  let season = currentSeason();
  if (req.query.season) season = seasons.find(x => String(x.id) === String(req.query.season)) || season;
  Object.assign(res.locals, {
    s, fmt, md, seasons, season, currentSeasonId: currentSeason() && currentSeason().id,
    teamLogo: teamLogoUrl, leagueLogo: leagueLogoUrl(s),
    today: fmt.todayISO(s.timezone), path: req.path, query: req.query,
    navTeams: stats.teamsMap().rows.filter(t => t.active),
    L: '', LG: '', ticker: () => [],
    title: '', msg: typeof req.query.ok === 'string' ? req.query.ok : '', err: typeof req.query.err === 'string' ? req.query.err : '',
  });
  next();
});

app.use('/api', require('./src/routes/api'));
app.use('/embed', require('./src/routes/embed'));
app.use('/admin', require('./src/routes/admin'));
app.use('/sites/:slug', require('./src/routes/teamsite'));
app.use('/', require('./src/routes/auth'));
app.use('/', require('./src/routes/public-moves'));
app.use('/', require('./src/routes/public'));

app.use((req, res) => {
  res.status(404).render('public/error', { title: 'Page not found', code: 404, message: "We couldn't find that page. It may have moved, or the game may have been rescheduled." });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const code = err.status || err.statusCode || 500;
  if (code >= 500) console.error(err);
  if (req.path.startsWith('/api/') || req.path.startsWith('/admin/api/') || (req.headers.accept || '').includes('application/json')) {
    return res.status(code).json({ error: code >= 500 ? 'Server error' : err.message });
  }
  res.status(code).render('public/error', { title: code === 403 ? 'Not allowed' : 'Something went wrong', code, message: code >= 500 ? 'An unexpected error occurred.' : err.message });
});

if (process.env.DEMO_SIMULATOR) require('./src/lib/simulator').start();

const PORT = Number(process.env.PORT) || 3000;
if (require.main === module) {
  app.listen(PORT, () => console.log(`${getSettings().league_name} running on http://localhost:${PORT}`));
}

module.exports = app;
