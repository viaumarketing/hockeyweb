'use strict';
// Admin panel: league setup, teams, rosters, schedule, results, live scorekeeping, news, sponsors, users.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');

const { all, get, run, tx, insert, update, startsLike, inSeason, UPLOAD_DIR } = require('../db');
const { getSettings, setSettings, DEFAULTS } = require('../lib/settings');
const { requireLogin, requireRole, isStaff, canManageTeam, canScore, mayEditGameRoster, canChangeResult, resultLock, hashPassword, checkPassword, endSessions } = require('../lib/auth');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const games = require('../lib/games');
const schedule = require('../lib/schedule');
const csv = require('../lib/csv');
const live = require('../lib/live');
const history = require('../lib/history');
const twostep = require('../lib/twostep');

const router = express.Router();

const IMG_TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' };
const IMG_MB = 5;
const multerImages = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString('hex') + IMG_TYPES[file.mimetype]),
  }),
  limits: { fileSize: IMG_MB * 1024 * 1024, files: 4 },
  fileFilter: (req, file, cb) => {
    const ok = !!IMG_TYPES[file.mimetype];
    if (!ok && file.originalname) req.badUpload = true;
    cb(null, ok);
  },
});
// What a file really is, from its first bytes: the browser's word for it isn't trusted.
function sniffImage(file) {
  let b = Buffer.alloc(512), n = 0;
  try { const fd = fs.openSync(file.path, 'r'); n = fs.readSync(fd, b, 0, 512, 0); fs.closeSync(fd); } catch { return null; }
  b = b.subarray(0, n);
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return '.jpg';
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return '.gif';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp';
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(b.toString('utf8'))) return '.svg';
  return null;
}
// Image uploads: files that aren't what they claim, or that the request didn't keep (refused,
// failed or replaced), are deleted; a file over the size limit is a message, not an error page.
const upload = {
  // bound: what the save does after the upload is still the user's in the change history
  any: () => (req, res, next) => multerImages.any()(req, res, history.bind(err => {
    const files = req.files || [];
    res.on('finish', () => { for (const f of files) if (!f.used) fs.unlink(f.path, () => {}); });
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `That image is larger than ${IMG_MB} MB. Pick a smaller one.` : 'The upload failed. Try again.';
      return back(res, backTo(req), msg, true);
    }
    req.files = files.filter(f => {
      if (sniffImage(f) === path.extname(f.filename)) return true;
      req.badUpload = true;
      return false;
    });
    next();
  })),
};
// the page a form was sent from (this site only), to go back to it
function backTo(req) {
  try {
    const u = new URL(req.get('Referer') || '', `${req.protocol}://${req.get('host')}`);
    if (u.host === req.get('host') && u.pathname.startsWith('/admin')) return u.pathname + u.search;
  } catch { /* fall back */ }
  return req.originalUrl;
}
const { csvUpload } = require('./admin-util');

router.use(requireLogin);
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  // the office is for league staff: a fan's account has its own page on the public site
  if (!isStaff(req.user)) {
    if (req.path.startsWith('/api/') || (req.headers.accept || '').includes('application/json')) return res.status(403).json({ error: 'League staff only' });
    return back(res, '/account', 'The league office is for league staff. This is your account page.', true);
  }
  // two-step sign-in the league requires: until it's set up, My Account is the only page that opens
  if (twostep.required(req.user) && !req.user.totp_on && !/^\/account(\/|$)/.test(req.path)) {
    if (req.path.startsWith('/api/') || (req.headers.accept || '').includes('application/json')) return res.status(403).json({ error: 'The league requires two-step sign-in for your account. Set it up under My Account to use the league office.' });
    return back(res, '/admin/account#two-step', 'The league requires two-step sign-in for your account. Set it up here to use the league office.', true);
  }
  // a team manager's account that isn't linked to a team yet can't change anything
  if (req.user.role === 'team' && !req.user.team_id && !/^\/account(\/|$)/.test(req.path)) {
    const e = new Error('Your account is not linked to a team yet. Ask the league office to link it.');
    e.status = 403;
    throw e;
  }
  if (req.path.startsWith('/api/')) return next();   // the console's JSON calls need no menu badges
  res.locals.u = req.user;
  res.locals.isAdmin = req.user.role === 'admin';
  // the teams a form offers: the active ones, plus the record's own team if it has gone inactive,
  // so saving a form never moves a game, story or account to another team
  const tm = st.teamsMap();
  res.locals.teamById = id => tm.map.get(Number(id)) || null;
  res.locals.teamChoices = (...keep) => tm.rows.filter(t => t.active || keep.map(Number).includes(t.id));
  res.locals.myTeam = req.user.team_id ? st.teamsMap().map.get(req.user.team_id) : null;
  res.locals.tradeBadge = req.user.role === 'scorekeeper' ? 0 : require('../lib/trades').needsAction(req.user).length;
  // claims to decide (the league), players on waivers a team could claim (a team manager)
  res.locals.waiverBadge = require('../lib/waivers').badge(req.user);
  res.locals.liveDraft = get("SELECT id, name FROM drafts WHERE status IN ('live', 'paused') ORDER BY id DESC LIMIT 1") || null;
  res.locals.disc = require('./admin-discipline').counts(req.user);
  if (req.user.role === 'admin') {
    const cur = require('../lib/settings').currentSeason();
    const br = cur ? require('../lib/playoffs').bracket(cur.id) : null;
    res.locals.playoffBadge = br && br.nextRound ? br.nextInfo.name : null;
  }
  next();
});

const adminOnly = requireRole('admin');
function forbid() { const e = new Error('You do not have permission to do that.'); e.status = 403; return e; }
function notFound() { const e = new Error('Not found'); e.status = 404; return e; }
function guardTeam(req, teamId) { if (!canManageTeam(req.user, teamId)) throw forbid(); }
// The message for the next page goes in a cookie it reads once, not in the address, so a link
// can't put words on the league office's pages.
function back(res, url, msg, isErr) {
  if (res.req && res.req.badUpload && !isErr) msg += ". The image wasn't saved: use a PNG, JPEG, GIF, WebP or SVG file";
  res.append('Set-Cookie', `hw_flash=${encodeURIComponent((isErr ? 'e' : 'o') + String(msg).slice(0, 600))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=120`);
  res.redirect(url);
}
const str = v => (v == null ? '' : String(v).trim());
const nul = v => (str(v) === '' ? null : str(v));
// a link typed by a user: a web address only (no javascript: or data: links); "www.x.com" gets https://
function webUrl(v) {
  let u = str(v);
  if (!u) return null;
  if (/^www\./i.test(u)) u = 'https://' + u;
  return /^https?:\/\/[^\s<>"']+$/i.test(u) ? u.slice(0, 500) : null;
}
const color = (v, d) => fmt.safeColor(str(v), d);
function imageField(req, field, current) {
  const f = (req.files || []).find(x => x.fieldname === field);
  if (f) { f.used = true; return `/uploads/${f.filename}`; }
  if (req.body[`${field}_clear`]) return null;
  const url = str(req.body[field]);
  if (url) return fmt.safeUrl(url) || current || null;
  return current || null;
}
function seasonParam(req) {
  const id = Number(req.query.season || (req.body && req.body.season_id));
  return (id && get('SELECT * FROM seasons WHERE id = ?', id)) || require('../lib/settings').currentSeason();
}

router.use(require('./admin-lists'));
router.use(require('./admin-waivers'));
router.use(require('./admin-trades'));
router.use(require('./admin-drafts'));
router.use(require('./admin-discipline'));
router.use(require('./admin-rules'));
router.use(require('./admin-playoffs'));
router.use(require('./admin-homedates'));
router.use(require('./admin-fans'));
router.use(require('./admin-video'));
router.use(require('./admin-passes'));
router.use(require('./admin-officials'));
router.use(require('./admin-awards'));
router.use(require('./admin-history'));
router.use(require('./admin-twostep'));

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------
router.get('/', (req, res) => {
  const s = getSettings();
  const today = fmt.todayISO(s.timezone);
  const season = res.locals.season;
  const sid = season ? season.id : 0;
  let todays = st.scheduleFor(sid, { from: today, to: today });
  let needs = st.decorateGames(all(`SELECT * FROM games WHERE season_id = ? AND date < ? AND status IN ('scheduled', 'live') ORDER BY date DESC LIMIT 20`, sid, today));
  let upcoming = st.decorateGames(all(`SELECT * FROM games WHERE season_id = ? AND date > ? AND status = 'scheduled' ORDER BY date, time LIMIT 8`, sid, today));
  if (req.user.role === 'team') {
    const mine = g => g.home_team_id === req.user.team_id || g.away_team_id === req.user.team_id;
    todays = todays.filter(mine); needs = needs.filter(mine); upcoming = upcoming.filter(mine);
  }
  const counts = {
    teams: get('SELECT COUNT(*) AS n FROM teams WHERE active = 1').n,
    players: get("SELECT COUNT(DISTINCT player_id) AS n FROM roster WHERE season_id = ? AND status NOT IN ('released', 'traded')", sid).n,
    played: get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND status = 'final'", sid).n,
    scheduled: get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND status = 'scheduled'", sid).n,
    live: get("SELECT COUNT(*) AS n FROM games WHERE status = 'live'").n,
    viewers: live.clientCount(),
  };
  const unsigned = req.user.role === 'admin' ? require('../lib/officials').awaitingSignoff({ days: 7 }) : [];
  const recaps = req.user.role === 'admin' ? require('../lib/recap').waiting() : 0;
  res.render('admin/dashboard', { title: 'Dashboard', todays, needs, upcoming, counts, unsigned, recaps, canScore: g => canScore(req.user, g) });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
router.get('/settings', adminOnly, (req, res) => {
  // every time zone, by region, the Americas first
  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : ['America/Toronto'];
  const cur = getSettings().timezone;
  if (cur && !zones.includes(cur)) zones.push(cur);
  const byRegion = new Map();
  for (const z of zones) { const r = z.includes('/') ? z.split('/')[0] : 'Other'; byRegion.set(r, [...(byRegion.get(r) || []), z]); }
  const tzs = [...byRegion].sort((a, b) => (a[0] === 'America' ? -1 : b[0] === 'America' ? 1 : a[0].localeCompare(b[0])));
  res.render('admin/settings', { title: 'League Settings', tzs, backups: require('../lib/backup').list() });
});
router.post('/settings', adminOnly, upload.any(), (req, res) => {
  const s = getSettings();
  const b = req.body;
  const out = {};
  for (const k of Object.keys(DEFAULTS)) if (k in b && k !== 'logo_url' && k !== 'totp_required') out[k] = str(b[k]);
  out.primary_color = color(b.primary_color, s.primary_color);
  out.accent_color = color(b.accent_color, s.accent_color);
  out.logo_url = imageField(req, 'logo_url', s.logo_url) || '';
  for (const k of ['points_win', 'points_otl', 'points_sol', 'period_minutes', 'ot_minutes', 'playoff_ot_minutes']) {
    if (k in b) out[k] = String(Math.max(0, Math.min(60, Number(b[k]) || 0)));
  }
  if ('ap_game_limit' in b) out.ap_game_limit = String(Math.max(0, Math.min(99, Math.floor(Number(b.ap_game_limit) || 0))));
  if ('review_pim' in b) out.review_pim = String(Math.max(0, Math.min(99, Math.floor(Number(b.review_pim) || 0))));
  out.base_domain = str(b.base_domain).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  for (const k of ['facebook', 'instagram', 'twitter', 'youtube', 'site_url']) if (k in b) out[k] = webUrl(b[k]) || '';
  if (out.timezone) { try { new Intl.DateTimeFormat('en', { timeZone: out.timezone }); } catch { delete out.timezone; } }
  if (!out.league_name) out.league_name = s.league_name;
  setSettings(out);
  back(res, '/admin/settings', 'Settings saved');
});

// Backups: the nightly copies kept on the server, and a fresh copy made on the spot
const backup = require('../lib/backup');
const moves = require('../lib/moves');
router.post('/backups/download', adminOnly, (req, res, next) => {
  let file;
  try { file = backup.fresh(); } catch (e) { return back(res, '/admin/settings', `The copy could not be made: ${e.message}`, true); }
  const tz = getSettings().timezone, m = fmt.nowMinutes(tz);
  const name = `league-${fmt.todayISO(tz)}-${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}.db`;
  res.download(file, name, err => {
    fs.rm(file, { force: true }, () => {});
    if (err && !res.headersSent) next(err);
  });
});
router.get('/backups/:name', adminOnly, (req, res, next) => {
  const file = backup.fileFor(req.params.name);
  if (!file) return next();
  res.download(file, req.params.name);
});

// ---------------------------------------------------------------------------
// Seasons & divisions
// ---------------------------------------------------------------------------
router.get('/league', adminOnly, (req, res) => {
  const seasons = all(`SELECT s.*, (SELECT COUNT(*) FROM games g WHERE g.season_id = s.id) AS games,
    (SELECT COUNT(*) FROM roster r WHERE r.season_id = s.id) AS players FROM seasons s ORDER BY start_date DESC, id DESC`);
  const divisions = all('SELECT d.*, (SELECT COUNT(*) FROM teams t WHERE t.division_id = d.id) AS teams FROM divisions d ORDER BY sort_order, name');
  res.render('admin/league', { title: 'Seasons & Divisions', seasonsList: seasons, divisions });
});
router.post('/seasons', adminOnly, (req, res) => {
  const name = str(req.body.name);
  if (!name) return back(res, '/admin/league', 'Season name is required', true);
  tx(() => {
    const id = insert('seasons', { name, start_date: nul(req.body.start_date), end_date: nul(req.body.end_date), is_current: 0 });
    if (req.body.is_current) { run('UPDATE seasons SET is_current = 0'); run('UPDATE seasons SET is_current = 1 WHERE id = ?', id); }
    const from = Number(req.body.copy_from);
    if (from) {
      run(`INSERT OR IGNORE INTO roster (season_id, team_id, player_id, number, status, letter)
        SELECT ?, team_id, player_id, number, status, letter FROM roster WHERE season_id = ? AND status NOT IN ('released', 'traded')`, id, from);
    }
  });
  back(res, '/admin/league', 'Season created');
});
router.post('/seasons/:id', adminOnly, (req, res) => {
  const id = Number(req.params.id);
  if (req.body.action === 'current') {
    const season = get('SELECT * FROM seasons WHERE id = ?', id);
    if (!season) return back(res, '/admin/league', 'That season was not found', true);
    tx(() => { run('UPDATE seasons SET is_current = 0'); run('UPDATE seasons SET is_current = 1 WHERE id = ?', id); });
    return back(res, '/admin/league', `${season.name} is now the current season`);
  }
  if (req.body.action === 'delete') {
    const season = get('SELECT id, is_current FROM seasons WHERE id = ?', id);
    if (!season) return back(res, '/admin/league', 'That season was already deleted', true);
    if (season.is_current) return back(res, '/admin/league', 'This is the current season. Make another season current before deleting it.', true);
    if (get('SELECT COUNT(*) AS n FROM seasons').n <= 1) return back(res, '/admin/league', 'The league needs at least one season', true);
    const n = get('SELECT COUNT(*) AS n FROM games WHERE season_id = ?', id).n;
    if (n) return back(res, '/admin/league', 'Delete the season\'s games first', true);
    run('DELETE FROM seasons WHERE id = ?', id);
    return back(res, '/admin/league', 'Season deleted');
  }
  update('seasons', id, { name: str(req.body.name) || 'Season', start_date: nul(req.body.start_date), end_date: nul(req.body.end_date) });
  back(res, '/admin/league', 'Season saved');
});
router.post('/divisions', adminOnly, (req, res) => {
  if (!str(req.body.name)) return back(res, '/admin/league', 'Division name is required', true);
  insert('divisions', { name: str(req.body.name), conference: nul(req.body.conference), sort_order: Number(req.body.sort_order) || 0 });
  back(res, '/admin/league', 'Division added');
});
router.post('/divisions/:id', adminOnly, (req, res) => {
  const id = Number(req.params.id);
  if (req.body.action === 'delete') { run('DELETE FROM divisions WHERE id = ?', id); return back(res, '/admin/league', 'Division deleted'); }
  update('divisions', id, { name: str(req.body.name), conference: nul(req.body.conference), sort_order: Number(req.body.sort_order) || 0 });
  back(res, '/admin/league', 'Division saved');
});

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------
router.get('/teams', (req, res) => {
  if (req.user.role !== 'admin') {
    if (req.user.team_id) return res.redirect(`/admin/teams/${req.user.team_id}`);
    throw forbid();
  }
  const sid = res.locals.season ? res.locals.season.id : 0;
  const teams = all(`SELECT t.*, d.name AS division_name, (SELECT COUNT(*) FROM roster r WHERE r.team_id = t.id AND r.season_id = ?) AS players
    FROM teams t LEFT JOIN divisions d ON d.id = t.division_id ORDER BY t.active DESC, d.sort_order, t.city`, sid);
  res.render('admin/teams', { title: 'Teams', teams });
});

function teamFields(req, current = {}) {
  const b = req.body;
  const out = {
    city: str(b.city) || current.city, name: str(b.name) || current.name,
    abbr: (str(b.abbr) || current.abbr || '').toUpperCase().slice(0, 5),
    primary_color: color(b.primary_color, current.primary_color || '#0b2346'),
    secondary_color: color(b.secondary_color, current.secondary_color || '#f2c14e'),
    logo_url: imageField(req, 'logo_url', current.logo_url),
    arena: nul(b.arena), arena_address: nul(b.arena_address), website: webUrl(b.website), email: nul(b.email), phone: nul(b.phone),
    facebook: webUrl(b.facebook), instagram: webUrl(b.instagram), twitter: webUrl(b.twitter), youtube: webUrl(b.youtube),
    tickets_url: webUrl(b.tickets_url), stream_url: webUrl(b.stream_url), tickets_info: nul(b.tickets_info), about: nul(b.about), founded: nul(b.founded),
  };
  if (req.user.role === 'admin') {
    out.division_id = Number(b.division_id) || null;
    out.custom_domain = nul(str(b.custom_domain).toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''));
    out.active = b.active ? 1 : 0;
    const slug = fmt.slugify(str(b.slug) || `${out.city} ${out.name}`);
    if (slug) out.slug = slug;
  }
  return out;
}

router.get('/teams/new', adminOnly, (req, res) => {
  res.render('admin/team-form', { title: 'New Team', t: { active: 1, primary_color: '#0b2346', secondary_color: '#f2c14e' }, staff: [], divisions: all('SELECT * FROM divisions ORDER BY sort_order, name') });
});
router.post('/teams', adminOnly, upload.any(), (req, res) => {
  const f = teamFields(req);
  if (!f.city || !f.name || !f.abbr) return back(res, '/admin/teams/new', 'City, name and abbreviation are required', true);
  if (get('SELECT id FROM teams WHERE slug = ?', f.slug)) f.slug = `${f.slug}-${Date.now().toString(36).slice(-4)}`;
  const id = insert('teams', f);
  back(res, `/admin/teams/${id}`, 'Team created');
});
router.get('/teams/:id', (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  res.render('admin/team-form', {
    title: `${t.city} ${t.name}`, t, staff: all('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order, id', t.id),
    divisions: all('SELECT * FROM divisions ORDER BY sort_order, name'),
  });
});
router.post('/teams/:id', upload.any(), (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  if (req.body.action === 'delete' && req.user.role === 'admin') {
    const n = get('SELECT COUNT(*) AS n FROM games WHERE home_team_id = ? OR away_team_id = ?', t.id, t.id).n;
    if (n) return back(res, `/admin/teams/${t.id}`, 'This team has games. Mark it inactive instead.', true);
    const moves = get('SELECT (SELECT COUNT(*) FROM draft_picks WHERE team_id = ? OR original_team_id = ?) + (SELECT COUNT(*) FROM trade_teams WHERE team_id = ?) AS n', t.id, t.id, t.id).n;
    if (moves) return back(res, `/admin/teams/${t.id}`, 'This team has draft picks or trades. Mark it inactive instead.', true);
    run('DELETE FROM teams WHERE id = ?', t.id);
    return back(res, '/admin/teams', 'Team deleted');
  }
  const f = teamFields(req, t);
  if (f.slug && f.slug !== t.slug && get('SELECT id FROM teams WHERE slug = ? AND id != ?', f.slug, t.id)) delete f.slug;
  if (f.custom_domain && get('SELECT id FROM teams WHERE custom_domain = ? AND id != ?', f.custom_domain, t.id)) return back(res, `/admin/teams/${t.id}`, 'That domain is used by another team', true);
  update('teams', t.id, f);
  back(res, `/admin/teams/${t.id}`, 'Team saved');
});
router.post('/teams/:id/staff', (req, res) => {
  const id = Number(req.params.id);
  guardTeam(req, id);
  if (str(req.body.name) && str(req.body.role)) {
    insert('staff', { team_id: id, name: str(req.body.name), role: str(req.body.role), email: nul(req.body.email), sort_order: Number(req.body.sort_order) || 0 });
  }
  back(res, `/admin/teams/${id}#staff`, 'Staff updated');
});
router.post('/staff/:id/delete', (req, res) => {
  const m = get('SELECT * FROM staff WHERE id = ?', Number(req.params.id));
  if (!m) throw notFound();
  guardTeam(req, m.team_id);
  run('DELETE FROM staff WHERE id = ?', m.id);
  back(res, `/admin/teams/${m.team_id}#staff`, 'Staff member removed');
});
router.post('/staff/:id', (req, res) => {
  const m = get('SELECT * FROM staff WHERE id = ?', Number(req.params.id));
  if (!m) throw notFound();
  guardTeam(req, m.team_id);
  const url = `/admin/teams/${m.team_id}#staff`;
  if (req.body.action === 'delete') { run('DELETE FROM staff WHERE id = ?', m.id); return back(res, url, `${m.name} removed from the staff`); }
  if (!str(req.body.name) || !str(req.body.role)) return back(res, url, 'A staff member needs a name and a role', true);
  update('staff', m.id, { name: str(req.body.name), role: str(req.body.role), email: nul(req.body.email), sort_order: Number(req.body.sort_order) || 0 });
  back(res, url, `${str(req.body.name)} saved`);
});

// ---------------------------------------------------------------------------
// Rosters & players
// ---------------------------------------------------------------------------
router.get('/teams/:id/roster', (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  const season = seasonParam(req);
  const roster = season ? require('../lib/suspensions').decorateRoster(st.teamRoster(season.id, t.id)) : [];
  res.render('admin/roster', { title: `${t.name} Roster`, t, rseason: season, roster, apGames: season ? st.apGameCounts(season.id) : new Map() });
});

// The roster as a spreadsheet, in the columns the import reads, so a team can edit it and bring it back.
router.get('/teams/:id/roster.csv', (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  const season = seasonParam(req);
  const rows = season ? st.teamRoster(season.id, t.id).filter(r => r.status !== 'traded') : [];
  const STATUS = { active: 'Active', AP: 'AP', injured: 'Injured', suspended: 'Suspended', released: 'Released' };
  res.type('text/csv').attachment(`${t.slug}-roster${season ? '-' + fmt.slugify(season.name) : ''}.csv`);
  res.send(csv.stringify(['#', 'First name', 'Last name', 'Position', 'Shoots', 'Birthdate', 'Hometown', 'Height', 'Weight', 'Status'],
    rows.map(r => [r.number || '', r.first_name, r.last_name, r.position, r.shoots || '', r.birthdate || '', r.hometown || '', r.height || '', r.weight || '', STATUS[r.status] || r.status])));
});

function playerFields(b) {
  return {
    first_name: str(b.first_name), last_name: str(b.last_name),
    position: ['C', 'LW', 'RW', 'F', 'D', 'G'].includes(b.position) ? b.position : 'F',
    shoots: ['L', 'R'].includes(b.shoots) ? b.shoots : null,
    birthdate: /^\d{4}-\d{2}-\d{2}$/.test(str(b.birthdate)) ? str(b.birthdate) : null,
    hometown: nul(b.hometown), height: nul(b.height), weight: Number(b.weight) || null,
  };
}

const ROSTER_STATUSES = ['active', 'injured', 'suspended', 'released', 'traded', 'AP'];
const rosterStatus = v => (ROSTER_STATUSES.includes(v) ? v : 'active');
const rosterLetter = v => (['C', 'A'].includes(v) ? v : null);
// Team managers work on the current season's roster; past seasons are the league office's.
function guardSeason(req, seasonId) {
  const cur = require('../lib/settings').currentSeason();
  if (req.user.role !== 'admin' && (!cur || cur.id !== seasonId)) throw forbid();
}

router.post('/teams/:id/roster', (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  const season = seasonParam(req);
  guardSeason(req, season.id);
  const url = `/admin/teams/${t.id}/roster?season=${season.id}`;
  let pid = Number(req.body.player_id);
  if (pid) {
    if (!get('SELECT 1 FROM players WHERE id = ?', pid)) return back(res, url, 'That player was not found', true);
    // a player already on another team this season moves by a trade or the league office
    const elsewhere = get(`SELECT t.city, t.name FROM roster r JOIN teams t ON t.id = r.team_id
      WHERE r.season_id = ? AND r.player_id = ? AND r.team_id != ? AND r.status NOT IN ('released', 'traded')`, season.id, pid, t.id);
    if (elsewhere && req.user.role !== 'admin') return back(res, url, `That player is on the ${elsewhere.city} ${elsewhere.name} roster. Ask the league office to move them.`, true);
  } else {
    const f = playerFields(req.body);
    if (!f.first_name || !f.last_name) return back(res, url, 'First and last name are required', true);
    // someone with this name is already in the system: pick them rather than make a second profile
    const same = all(`SELECT p.*, (SELECT t.abbr FROM roster r JOIN teams t ON t.id = r.team_id WHERE r.player_id = p.id ORDER BY r.season_id DESC, r.id DESC LIMIT 1) AS team
      FROM players p WHERE fold(trim(p.first_name)) = fold(?) AND fold(trim(p.last_name)) = fold(?)`, f.first_name, f.last_name)
      .filter(p => !f.birthdate || !p.birthdate || p.birthdate === f.birthdate);
    if (same.length && !req.body.new_person) {
      const desc = same.map(p => [p.birthdate ? 'born ' + p.birthdate.slice(0, 4) : null, p.team ? 'last with ' + p.team : null].filter(Boolean).join(', ') || 'no details').join('; ');
      return back(res, url + '#add', `${f.first_name} ${f.last_name} is already in the system (${desc}). Find them under "Already in the system?" to add them, or tick "This is a different person" to make a new profile.`, true);
    }
    pid = insert('players', f);
  }
  const before = get('SELECT status FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', season.id, t.id, pid);
  const status = rosterStatus(req.body.status);
  run(`INSERT INTO roster (season_id, team_id, player_id, number, status, letter) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(season_id, team_id, player_id) DO UPDATE SET number = excluded.number, status = excluded.status, letter = excluded.letter`,
  season.id, t.id, pid, nul(req.body.number), status, rosterLetter(req.body.letter));
  if (!before || ['released', 'traded'].includes(before.status)) moves.joined({ seasonId: season.id, teamId: t.id, playerId: pid, status, userId: req.user.id });
  const pl = get('SELECT first_name, last_name FROM players WHERE id = ?', pid);
  back(res, url, `${pl.first_name} ${pl.last_name} added to the roster${rosterWarnings(season.id, t.id)}`);
});

// Import from a spreadsheet: first a preview of what will change, then the import itself.
router.post('/teams/:id/roster/import', csvUpload.single('file'), (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  const season = seasonParam(req);
  guardSeason(req, season.id);
  const url = `/admin/teams/${t.id}/roster?season=${season.id}`;
  const text = req.file ? req.file.buffer.toString('utf8') : str(req.body.csv);
  if (!text) return back(res, url + '#import', 'Choose a CSV file or paste the rows first', true);
  const ri = require('../lib/roster-import');
  const p = ri.plan(text, t.id, season.id);
  if (p.error) return back(res, url + '#import', p.error, true);
  if (req.body.confirm !== '1') {
    return res.render('admin/roster-import', { title: `Import roster · ${t.city} ${t.name}`, t, rseason: season, p, text, LABELS: ri.LABELS });
  }
  const { done } = ri.apply(p, t.id, season.id);
  const c = p.counts;
  const parts = [c.new && `${c.new} new player${c.new === 1 ? '' : 's'}`, c.add && `${c.add} added from the system`, c.update && `${c.update} updated`].filter(Boolean);
  back(res, url, done ? `Roster imported: ${parts.join(', ')}${c.skip ? `. ${c.skip} line${c.skip === 1 ? ' was' : 's were'} skipped` : ''}` : 'Nothing to change: the roster already matches the file');
});

// The whole roster saved at once (numbers, status, C/A), so edits to several rows are all kept.
router.post('/teams/:id/roster/save', (req, res) => {
  const t = get('SELECT * FROM teams WHERE id = ?', Number(req.params.id));
  if (!t) throw notFound();
  guardTeam(req, t.id);
  const season = seasonParam(req);
  guardSeason(req, season.id);
  const url = `/admin/teams/${t.id}/roster?season=${season.id}`;
  const b = req.body, remove = Number(b.remove) || 0;
  let changed = 0, removed = null;
  tx(() => {
    for (const r of all('SELECT r.*, p.first_name, p.last_name FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ?', season.id, t.id)) {
      if (r.id === remove) {
        run('DELETE FROM roster WHERE id = ?', r.id);
        removed = `${r.first_name} ${r.last_name}`;
        if (!['released', 'traded'].includes(r.status)) moves.left({ seasonId: season.id, teamId: t.id, playerId: r.player_id, userId: req.user.id });
        continue;
      }
      const has = k => `${k}_${r.id}` in b;
      if (!has('number') && !has('status') && !has('letter')) continue;   // added since the page was opened
      const f = {
        number: has('number') ? nul(String(b[`number_${r.id}`]).replace(/^#/, '')) : r.number,
        status: has('status') ? rosterStatus(b[`status_${r.id}`]) : r.status,
        letter: has('letter') ? rosterLetter(b[`letter_${r.id}`]) : r.letter,
      };
      if (f.number !== r.number || f.status !== r.status || f.letter !== r.letter) { update('roster', r.id, f); changed++; }
      if (f.status !== r.status) moves.statusChanged({ seasonId: season.id, teamId: t.id, playerId: r.player_id, from: r.status, to: f.status, userId: req.user.id });
    }
  });
  const msg = [removed && `${removed} removed from the roster`, changed && `${changed} player${changed === 1 ? '' : 's'} updated`].filter(Boolean).join('. ') || 'No changes to save';
  back(res, url, msg + rosterWarnings(season.id, t.id));
});
// Things worth a second look on a roster: two players with one number, more than one captain.
function rosterWarnings(seasonId, teamId) {
  const rows = all(`SELECT r.number, r.letter, p.first_name, p.last_name FROM roster r JOIN players p ON p.id = r.player_id
    WHERE r.season_id = ? AND r.team_id = ? AND r.status NOT IN ('released', 'traded')`, seasonId, teamId);
  const out = [], byNum = new Map();
  for (const r of rows) if (r.number) byNum.set(r.number, [...(byNum.get(r.number) || []), `${r.first_name} ${r.last_name}`]);
  for (const [n, who] of byNum) if (who.length > 1) out.push(`#${n} is worn by ${who.join(' and ')}`);
  const caps = rows.filter(r => r.letter === 'C');
  if (caps.length > 1) out.push(`${caps.length} players have the C`);
  return out.length ? `. Check this: ${out.join('; ')}.` : '';
}

router.post('/roster/:id', (req, res) => {
  const r = get('SELECT * FROM roster WHERE id = ?', Number(req.params.id));
  if (!r) throw notFound();
  guardTeam(req, r.team_id);
  guardSeason(req, r.season_id);
  const url = `/admin/teams/${r.team_id}/roster?season=${r.season_id}`;
  if (req.body.action === 'delete') {
    run('DELETE FROM roster WHERE id = ?', r.id);
    if (!['released', 'traded'].includes(r.status)) moves.left({ seasonId: r.season_id, teamId: r.team_id, playerId: r.player_id, userId: req.user.id });
    return back(res, url, 'Removed from roster');
  }
  if (req.body.action === 'move' && req.user.role === 'admin') {
    const to = Number(req.body.to_team);
    if (to && to !== r.team_id) {
      tx(() => {
        run("UPDATE roster SET status = 'released' WHERE id = ?", r.id);
        run(`INSERT INTO roster (season_id, team_id, player_id, number, status) VALUES (?, ?, ?, ?, 'active')
          ON CONFLICT(season_id, team_id, player_id) DO UPDATE SET status = 'active'`, r.season_id, to, r.player_id, r.number);
        moves.joined({ seasonId: r.season_id, teamId: to, playerId: r.player_id, status: 'active', otherTeamId: r.team_id, userId: req.user.id });
      });
      const dest = st.teamsMap().map.get(to);
      return back(res, url, `Player moved to ${dest ? dest.city + ' ' + dest.name : 'the new team'}${rosterWarnings(r.season_id, to)}`);
    }
  }
  const status = rosterStatus(req.body.status);
  update('roster', r.id, { number: nul(req.body.number), status, letter: rosterLetter(req.body.letter) });
  if (status !== r.status) moves.statusChanged({ seasonId: r.season_id, teamId: r.team_id, playerId: r.player_id, from: r.status, to: status, userId: req.user.id });
  back(res, url, 'Roster updated');
});

// Take a roster move off the public Transactions page (a mistake, or not news).
router.post('/moves/:id/delete', adminOnly, (req, res) => {
  run('DELETE FROM roster_moves WHERE id = ?', Number(req.params.id));
  let to = '/transactions';
  try { const r = new URL(req.get('Referer') || '', `${req.protocol}://${req.get('host')}`); if (r.host === req.get('host') && /^\/(transactions|sites\/)/.test(r.pathname)) to = r.pathname + r.search; } catch { /* the default */ }
  res.redirect(303, to);
});

// Players: one row each, with the team they are on in the chosen season.
const PLAYER_PAGE = 100;
router.get('/players', (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  const q = str(req.query.q);
  const sid = res.locals.season ? res.locals.season.id : 0;
  const where = [], p = [sid];
  for (const like of startsLike(q)) { where.push("words(p.first_name || ' ' || p.last_name || ' ' || COALESCE(p.hometown, '')) LIKE ?"); p.push(like); }
  const team = req.user.role === 'team' ? req.user.team_id : (req.query.team === 'none' ? 'none' : Number(req.query.team) || null);
  if (team === 'none') where.push('r.id IS NULL');
  else if (team) { where.push('r.team_id = ?'); p.push(team); }
  const pos = ['C', 'LW', 'RW', 'F', 'D', 'G'].includes(req.query.pos) ? req.query.pos : null;
  if (pos) { where.push(pos === 'F' ? "p.position IN ('C', 'LW', 'RW', 'F')" : 'p.position = ?'); if (pos !== 'F') p.push(pos); }
  // a player traded during the season has two roster rows: the one that counts is where they are now
  const from = `FROM players p LEFT JOIN roster r ON r.id = (SELECT r2.id FROM roster r2 WHERE r2.player_id = p.id AND r2.season_id = ?
      ORDER BY r2.status IN ('traded', 'released'), r2.id DESC LIMIT 1) ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const total = get(`SELECT COUNT(*) AS n ${from}`, ...p).n;
  const pages = Math.max(1, Math.ceil(total / PLAYER_PAGE));
  const page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
  const players = all(`SELECT p.*, r.number, r.team_id, r.status ${from} ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE LIMIT ? OFFSET ?`, ...p, PLAYER_PAGE, (page - 1) * PLAYER_PAGE)
    .map(x => ({ ...x, team: x.team_id ? st.teamsMap().map.get(x.team_id) : null }));
  res.render('admin/players', { title: 'Players', players, q, team, pos, total, page, pages, perPage: PLAYER_PAGE });
});

// Find players already in the system, to add them to a roster (the roster page's search box).
router.get('/players/search', (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  const likes = startsLike(req.query.q);
  if (likes.reduce((n, l) => n + l.length - 3, 0) < 2) return res.json([]);   // at least two letters typed
  const sid = Number(req.query.season) || (require('../lib/settings').currentSeason() || {}).id || 0;
  const teamId = Number(req.query.team) || 0;
  const rows = all(`SELECT p.id, p.first_name, p.last_name, p.position, p.birthdate, p.hometown FROM players p
    WHERE ${likes.map(() => "words(p.first_name || ' ' || p.last_name) LIKE ?").join(' AND ')}
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE LIMIT 12`, ...likes);
  const tm = st.teamsMap().map;
  res.json(rows.map(x => {
    const now = get(`SELECT team_id, status FROM roster WHERE player_id = ? AND season_id = ? AND status NOT IN ('released', 'traded') ORDER BY team_id = ? DESC, id DESC LIMIT 1`, x.id, sid, teamId);
    const last = now ? null : get('SELECT r.team_id, s.name FROM roster r JOIN seasons s ON s.id = r.season_id WHERE r.player_id = ? ORDER BY s.start_date DESC, r.id DESC LIMIT 1', x.id);
    return {
      id: x.id, name: `${x.first_name} ${x.last_name}`, pos: x.position, born: x.birthdate ? x.birthdate.slice(0, 4) : null, hometown: x.hometown,
      here: !!(now && now.team_id === teamId),
      team: now ? tm.get(now.team_id).abbr + (now.status === 'AP' ? ' (AP)' : '') : null,
      last: last ? `${tm.get(last.team_id).abbr}, ${last.name}` : null,
    };
  }));
});

// A team manager edits the players on their team now, not ones who were traded or released.
function canEditPlayer(user, playerId) {
  if (user.role === 'admin') return true;
  if (user.role !== 'team' || !user.team_id) return false;
  const cur = require('../lib/settings').currentSeason();
  return !!(cur && get("SELECT 1 FROM roster WHERE player_id = ? AND team_id = ? AND season_id = ? AND status NOT IN ('released', 'traded')", playerId, user.team_id, cur.id));
}
router.get('/players/:id', (req, res) => {
  const p = get('SELECT * FROM players WHERE id = ?', Number(req.params.id));
  if (!p) throw notFound();
  if (!canEditPlayer(req.user, p.id)) throw forbid();
  res.render('admin/player-form', { title: `${p.first_name} ${p.last_name}`, p, history: st.playerSeasons(p.id), changeLog: req.user.role === 'admin' ? history.list({ player: p.id }, 5) : null });
});
router.post('/players/:id', upload.any(), (req, res) => {
  const p = get('SELECT * FROM players WHERE id = ?', Number(req.params.id));
  if (!p) throw notFound();
  if (!canEditPlayer(req.user, p.id)) throw forbid();
  if (req.body.action === 'delete' && req.user.role === 'admin') {
    run('DELETE FROM players WHERE id = ?', p.id);
    return back(res, '/admin/players', 'Player deleted');
  }
  const f = playerFields(req.body);
  if (!f.first_name || !f.last_name) return back(res, `/admin/players/${p.id}`, 'Name is required', true);
  f.bio = nul(req.body.bio);
  f.photo_url = imageField(req, 'photo_url', p.photo_url);
  update('players', p.id, f);
  back(res, `/admin/players/${p.id}`, 'Player saved');
});

// ---------------------------------------------------------------------------
// Schedule & games
// ---------------------------------------------------------------------------
router.get('/schedule', (req, res) => {
  const season = seasonParam(req);
  const teamId = Number(req.query.team) || (req.user.role === 'team' ? req.user.team_id : null);
  const status = ['scheduled', 'live', 'final', 'postponed', 'cancelled', 'needs-result'].includes(req.query.status) ? req.query.status : null;
  let list = season ? st.scheduleFor(season.id, { teamId, status: status === 'needs-result' ? 'scheduled' : status, withUnneeded: true }) : [];
  if (status === 'needs-result') { const today = res.locals.today; list = list.filter(g => g.date < today); }
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : null;
  const months = [...new Set(list.map(g => g.date.slice(0, 7)))];
  if (month) list = list.filter(g => g.date.startsWith(month));
  res.render('admin/schedule', { title: 'Schedule & Results', list, sseason: season, teamId, status, month, months, canScore: g => canScore(req.user, g) });
});

function gameFields(b) {
  const home = Number(b.home_team_id), away = Number(b.away_team_id);
  if (!home || !away || home === away) { const e = new Error('Choose two different teams'); e.status = 400; throw e; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str(b.date))) { const e = new Error('A valid date is required'); e.status = 400; throw e; }
  const homeTeam = get('SELECT arena FROM teams WHERE id = ?', home);
  if (!homeTeam || !get('SELECT 1 FROM teams WHERE id = ?', away)) { const e = new Error('That team was not found'); e.status = 400; throw e; }
  return {
    date: str(b.date), time: /^\d{2}:\d{2}$/.test(str(b.time)) ? str(b.time) : null,
    home_team_id: home, away_team_id: away, venue: nul(b.venue) || (homeTeam && homeTeam.arena) || null,
    game_type: ['regular', 'playoff', 'exhibition'].includes(b.game_type) ? b.game_type : 'regular',
    game_number: nul(b.game_number), series_label: nul(b.series_label), notes: nul(b.notes), stream_url: webUrl(b.stream_url),
    // another camera than the home team's rink's (a neutral rink); empty: the home team's
    camera_id: Number(b.camera_id) && get('SELECT 1 FROM cameras WHERE id = ?', Number(b.camera_id)) ? Number(b.camera_id) : null,
    // free to watch with an account when video needs a pass (only from the form that shows the box)
    ...(b.free_video_shown ? { free_video: b.free_video ? 1 : 0 } : {}),
  };
}

// Other games the same day that share a team, or the rink at the same time: worth a second look.
function clashes(f, exceptId) {
  const tm = st.teamsMap().map, out = [];
  for (const o of all(`SELECT * FROM games WHERE date = ? AND id != ? AND status != 'cancelled' AND auto_cancelled = 0`, f.date, exceptId || 0)) {
    const vs = `${tm.get(o.away_team_id).abbr} at ${tm.get(o.home_team_id).abbr}`;
    const both = [f.home_team_id, f.away_team_id].filter(t => t === o.home_team_id || t === o.away_team_id);
    if (both.length) out.push(`${both.map(t => tm.get(t).city).join(' and ')} already play${both.length === 1 ? 's' : ''} that day (${vs}${o.time ? ', ' + fmt.fmtTime(o.time) : ''})`);
    else if (f.venue && o.venue && f.venue.toLowerCase() === o.venue.toLowerCase() && f.time && o.time === f.time) out.push(`${o.venue} already has a game at ${fmt.fmtTime(o.time)} (${vs})`);
  }
  return out.length ? `. Check this: ${out.join('; ')}.` : '';
}

router.post('/games', adminOnly, (req, res) => {
  const season = seasonParam(req);
  try {
    const f = gameFields(req.body);
    const id = insert('games', { ...f, season_id: season.id });
    live.publish(id);
    back(res, `/admin/schedule?season=${season.id}#g${id}`, `Game added (${fmt.fmtDate(f.date, 'medium')})${clashes(f, id)}`);
  } catch (e) { back(res, `/admin/schedule?season=${season.id}#add`, e.message, true); }
});

// Schedule generator: from each team's home dates, or league game nights.
function generatorForm(season) {
  const hd = require('../lib/homedates');
  const m = hd.getMatchups();
  const hasDates = season && get('SELECT 1 FROM home_dates WHERE season_id = ? LIMIT 1', season.id);
  return {
    source: hasDates ? 'home_dates' : 'nights', m_mode: m.mode, m_div: m.div, m_other: m.other, m_all: m.all,
    start_date: season && season.start_date, end_date: season && season.end_date, days: ['5', '6', '0'], t5: '19:30', t6: '19:00', t0: '14:00',
    teams: st.teamsMap().rows.filter(t => t.active).map(t => String(t.id)),
  };
}
function renderGenerator(res, season, form, preview) {
  const hd = require('../lib/homedates');
  const sel = new Set((form.teams || []).map(Number));
  const matchups = schedule.normalizeMatchups({ mode: form.m_mode, div: form.m_div, other: form.m_other, all: form.m_all });
  res.render('admin/generate', {
    title: 'Schedule Generator', gseason: season, form, preview, matchups, splitText: schedule.splitText,
    homeSum: season ? hd.summary(season.id, matchups).filter(r => sel.has(r.team.id)) : [],
  });
}
router.get('/schedule/generate', adminOnly, (req, res) => {
  const season = seasonParam(req);
  renderGenerator(res, season, generatorForm(season), null);
});
router.post('/schedule/generate', adminOnly, (req, res) => {
  const hd = require('../lib/homedates');
  const season = seasonParam(req);
  if (!season) return back(res, '/admin/schedule', 'Create a season first', true);
  const b = req.body;
  const arr = v => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const form = { ...b, days: arr(b.days), teams: arr(b.teams), source: b.source === 'nights' ? 'nights' : 'home_dates' };
  // fields of the other date source aren't sent while hidden: keep their defaults for switching over
  const def = generatorForm(season);
  for (const k of ['start_date', 'end_date', 't0', 't1', 't2', 't3', 't4', 't5', 't6']) if (form[k] == null || form[k] === '') form[k] = def[k] || '';
  if (form.source !== 'nights' && !form.days.length) form.days = def.days;
  const matchups = hd.saveMatchups({ mode: b.m_mode, div: b.m_div, other: b.m_other, all: b.m_all });
  Object.assign(form, { m_mode: matchups.mode, m_div: matchups.div, m_other: matchups.other, m_all: matchups.all });
  const gameType = b.game_type === 'exhibition' ? 'exhibition' : 'regular';
  const teamsById = st.teamsMap().map;
  const teams = form.teams.map(Number).map(id => teamsById.get(id)).filter(Boolean);
  const seed = Number(b.seed) || 1 + Math.floor(Math.random() * 99999);
  form.seed = String(seed);
  const replace = !!b.replace;
  // what the preview was made from: Create only saves the previewed games if none of it changed
  const sig = crypto.createHash('sha1').update(JSON.stringify([season.id, form.source, matchups, teams.map(t => t.id).sort((x, y) => x - y), gameType, replace, seed,
    form.source === 'nights' ? [b.start_date, b.end_date, b.skip, form.days.slice().sort(), [0, 1, 2, 3, 4, 5, 6].map(d => b[`t${d}`])] : []])).digest('hex').slice(0, 16);
  if (b.commit) {
    let plan = null;
    try { plan = b.sig === sig ? JSON.parse(b.plan || 'null') : null; } catch { plan = null; }
    const ids = new Set(teams.map(t => t.id));
    const ok = Array.isArray(plan) && plan.length && plan.every(g => Array.isArray(g) && /^\d{4}-\d{2}-\d{2}$/.test(g[0]) && (g[1] == null || /^\d{2}:\d{2}$/.test(g[1]))
      && ids.has(g[2]) && ids.has(g[3]) && g[2] !== g[3] && (g[4] == null || (typeof g[4] === 'string' && g[4].length <= 120)));
    if (ok) {
      const n = tx(() => {
        if (replace) run("DELETE FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = ? AND id NOT IN (SELECT DISTINCT game_id FROM game_events)", season.id, gameType);
        for (const [date, time, home, away, venue] of plan) {
          insert('games', { season_id: season.id, date, time: time || null, home_team_id: home, away_team_id: away, game_type: gameType, venue: venue || (teamsById.get(home) || {}).arena || null });
        }
        return plan.length;
      });
      return back(res, `/admin/schedule?season=${season.id}`, `${n} games created`);
    }
    res.locals.err = 'The settings changed after the preview. Check this new preview, then click Create games.';
  }
  // games that stay: everything when adding, only played games (or games with events) when replacing
  const keepSql = `SELECT id, date, home_team_id, away_team_id, game_type FROM games WHERE season_id = ? AND status != 'cancelled'
    ${replace ? "AND NOT (status = 'scheduled' AND game_type = ? AND id NOT IN (SELECT DISTINCT game_id FROM game_events))" : ''}`;
  const kept = all(keepSql, ...(replace ? [season.id, gameType] : [season.id]));
  let result;
  if (form.source === 'home_dates') {
    result = schedule.fromHomeDates({
      teams, matchups, seed,
      slots: hd.slotsFor(season.id, teams.map(t => t.id)),
      existing: kept.filter(g => g.game_type === gameType),
      blocked: kept.filter(g => g.game_type !== gameType),
    });
    if (!result.error && !result.games.length && !result.unplacedCount) {
      result.error = hd.slotsFor(season.id, teams.map(t => t.id)).length ? 'Every game the matchups call for is already on the schedule.' : 'No home dates have been entered for these teams yet.';
    }
  } else {
    const times = {};
    for (let d = 0; d < 7; d++) if (b[`t${d}`]) times[d] = str(b[`t${d}`]);
    result = schedule.generate({
      teams, matchups, startDate: str(b.start_date), endDate: nul(b.end_date), days: form.days.map(Number),
      times, skip: str(b.skip).split(/[\s,]+/), seed,
    });
    // game nights don't look at the games that stay: say so when a new game lands on a team's game day
    const sel0 = new Set(teams.map(t => t.id));
    const busy = new Set(), mine = kept.filter(g => sel0.has(g.home_team_id) || sel0.has(g.away_team_id));
    for (const g of mine) busy.add(`${g.home_team_id}:${g.date}`).add(`${g.away_team_id}:${g.date}`);
    const clash = (result.games || []).filter(g => busy.has(`${g.home_team_id}:${g.date}`) || busy.has(`${g.away_team_id}:${g.date}`));
    result.warnings = [];
    if (clash.length) {
      const last = mine.reduce((d, g) => (g.date > d ? g.date : d), '');
      result.warnings.push(`${clash.length} new game${clash.length === 1 ? ' falls' : 's fall'} on a day when one of the teams already has a game on the schedule (the first on ${clash[0].date}). `
        + `Set the first game date after ${last}${replace ? ', the last game that stays' : ", or tick Replace to drop the games that haven't been played"}.`);
    }
  }
  // per team: games, home and away, against the matchups (counting games that stay on the schedule)
  const needs = schedule.teamNeeds(teams, matchups);
  const sel = new Set(teams.map(t => t.id));
  const all2 = [...result.games, ...(form.source === 'home_dates' ? kept.filter(g => g.game_type === gameType && sel.has(g.home_team_id) && sel.has(g.away_team_id)) : [])];
  const grid = new Map();   // "home:away" -> games
  for (const g of all2) grid.set(`${g.home_team_id}:${g.away_team_id}`, (grid.get(`${g.home_team_id}:${g.away_team_id}`) || 0) + 1);
  const extra = new Map((result.perTeam || []).map(p => [p.team_id, p]));
  const balance = teams.map(t => {
    let home = 0, away = 0;
    for (const g of all2) { if (g.home_team_id === t.id) home++; else if (g.away_team_id === t.id) away++; }
    return { team: t, home, away, games: home + away, need: needs.get(t.id), x: extra.get(t.id) || null };
  });
  const decorate = g => ({ ...g, home: teamsById.get(g.home_team_id), away: teamsById.get(g.away_team_id) });
  renderGenerator(res, season, form, {
    ...result, seed, games: result.games.map(decorate), unplaced: (result.unplaced || []).map(decorate),
    unused: (result.unused || []).map(u => ({ ...u, team: teamsById.get(u.team_id) })), balance, grid, teams, kept: form.source === 'home_dates' ? result.existing : 0,
    sig, plan: JSON.stringify(result.games.map(g => [g.date, g.time || null, g.home_team_id, g.away_team_id, g.venue || null])),
  });
});

router.post('/schedule/import', adminOnly, csvUpload.single('file'), (req, res) => {
  const season = seasonParam(req);
  const url = `/admin/schedule?season=${season.id}`;
  const rows = csv.parseObjects(req.file ? req.file.buffer.toString('utf8') : str(req.body.csv));
  const teams = st.teamsMap().rows;
  const key = v => str(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const find = v => teams.find(t => [t.abbr, t.slug, t.name, t.city, `${t.city} ${t.name}`].some(k => key(k) === key(v)));
  const { parseTime } = require('../lib/homedates'), { parseDate } = require('../lib/roster-import');
  const skipped = [];
  let n = 0;
  tx(() => {
    rows.forEach((r, i) => {
      const why = [], awayName = r.away || r.visitor || r.visitors;
      const home = str(r.home) && find(r.home), away = str(awayName) && find(awayName);
      if (!home) why.push(str(r.home) ? `no team called "${str(r.home)}"` : 'no home team');
      if (!away) why.push(str(awayName) ? `no team called "${str(awayName)}"` : 'no away team');
      if (home && away && home.id === away.id) why.push('the same team twice');
      const date = parseDate(str(r.date));
      if (!date) why.push(str(r.date) ? `"${str(r.date)}" isn't a date we can read for sure (use 2027-01-08)` : 'no date');
      let time = null;
      try { time = parseTime(r.time); } catch (e) { why.push(e.message.replace(/\.$/, '')); }
      if (why.length) { skipped.push(`row ${i + 2}: ${why.join(', ')}`); return; }
      insert('games', { season_id: season.id, date, time, home_team_id: home.id, away_team_id: away.id, venue: str(r.venue) || home.arena, game_type: ['playoff', 'exhibition'].includes(str(r.type).toLowerCase()) ? str(r.type).toLowerCase() : 'regular', game_number: nul(r.game || r.number) });
      n++;
    });
  });
  const more = skipped.length > 5 ? `; and ${skipped.length - 5} more` : '';
  back(res, url, `Imported ${n} game${n === 1 ? '' : 's'}${skipped.length ? `. Skipped ${skipped.length}: ${skipped.slice(0, 5).join('; ')}${more}.` : ''}`, n === 0);
});

router.post('/schedule/clear', adminOnly, (req, res) => {
  const season = seasonParam(req);
  const r = run("DELETE FROM games WHERE season_id = ? AND status = 'scheduled' AND id NOT IN (SELECT DISTINCT game_id FROM game_events)", season.id);
  back(res, `/admin/schedule?season=${season.id}`, `Deleted ${r.changes} unplayed games`);
});

router.get('/games/:id', (req, res) => {
  const g = games.getGame(req.params.id);
  if (!canScore(req.user, g)) throw forbid();
  const detail = st.gameDetail(g.id);
  const susp = require('../lib/suspensions');
  const teamsFixed = g.series_id ? 'The teams come from the playoff series.'
    : get('SELECT 1 FROM game_events WHERE game_id = ? UNION SELECT 1 FROM game_lineups WHERE game_id = ? UNION SELECT 1 FROM game_shots WHERE game_id = ? LIMIT 1', g.id, g.id, g.id)
      ? "The teams can't change once the game has a scoresheet." : null;
  const cams = req.user.role === 'admin' ? all('SELECT id, name, provider FROM cameras ORDER BY name') : [];
  const homeCam = cams.find(c => c.id === (st.teamsMap().map.get(g.home_team_id) || {}).camera_id) || null;
  const off = require('../lib/officials');
  const crew = off.crew(g.id);
  const officials = req.user.role === 'admin' ? off.list({ activeOnly: true }).concat(crew.filter(o => !o.active)) : [];
  res.render('admin/game-form', {
    title: `Game #${g.game_number || g.id}`, g, detail, teamsFixed, lock: resultLock(req.user, g), suspended: susp.forGame(g.id), penaltySusp: susp.byEvent(g.id), gameNote: susp.gameNote, cams, homeCam,
    crew, places: off.places(crew), officials, conflicts: crew.length ? off.conflicts(g.id) : [], sheet: off.sheet(g),
    reports: req.user.role === 'admin' ? off.reports({ gameId: g.id }) : [],
    recap: req.user.role === 'admin' ? require('../lib/recap').info(g.id) : null, changeLog: req.user.role === 'admin' ? history.list({ game: g.id }, 5) : null, cfg: require('../lib/recap').config(), shareUrls: { wide: require('../lib/share').url(g.id, 'wide'), square: require('../lib/share').url(g.id, 'square') },
  });
});
// The game's recap (recap.js): written (again) from the game sheet, or published
router.post('/games/:id/recap', adminOnly, async (req, res) => {
  const g = games.getGame(req.params.id);
  const url = `/admin/games/${g.id}#recap`;
  const recap = require('../lib/recap');
  if (req.body.action === 'publish') {
    const r = recap.info(g.id);
    if (!r || !r.story) return back(res, url, 'There is no recap to publish', true);
    if (!r.story.published) run('UPDATE news SET published = 1, published_at = ? WHERE id = ?', fmt.nowLocal(getSettings().timezone), r.story.id);
    return back(res, url, 'Recap published');
  }
  if (g.status !== 'final') return back(res, url, 'A recap is written once the game is final', true);
  const had = recap.info(g.id);
  const out = await recap.rewrite(g.id);
  const r = recap.info(g.id);
  if (!r || !r.story || out === 'failed') return back(res, url, "The recap couldn't be written. Try again in a moment.", true);
  const what = had && had.story ? 'Recap written again from the game sheet' : r.story.published ? 'Recap written and published' : 'Recap written. It is a draft: publish it when it is ready';
  back(res, url, r.note ? `${what}. Claude couldn't write it (${r.note}), so the site wrote it.` : what);
});
router.post('/games/:id', (req, res) => {
  const g = games.getGame(req.params.id);
  const url = `/admin/games/${g.id}`;
  const a = req.body.action;
  if (a === 'result') {
    if (!canChangeResult(req.user, g)) throw forbid();
    if (g.date > fmt.todayISO(getSettings().timezone)) return back(res, url, "This game hasn't been played yet. If it was played on another day, change its date first.", true);
    try { games.quickResult(g.id, req.body); } catch (e) { if (e.status === 400) return back(res, url, e.message, true); throw e; }
    return back(res, url, 'Final score saved');
  }
  if (req.user.role !== 'admin') throw forbid();
  if (a === 'delete') {
    require('../lib/recap').withdraw(g.id);   // the site's story about it goes too, unless it was edited
    run('DELETE FROM games WHERE id = ?', g.id);
    return back(res, `/admin/schedule?season=${g.season_id}`, 'Game deleted');
  }
  if (['scheduled', 'postponed', 'cancelled'].includes(a)) {
    try { games.setStatus(g.id, a); } catch (e) { if (e.status === 400) return back(res, url, e.message, true); throw e; }
    return back(res, url, `Game marked ${a}`);
  }
  try {
    const f = gameFields(req.body);
    if (f.home_team_id !== g.home_team_id || f.away_team_id !== g.away_team_id) {
      if (g.series_id) return back(res, url, "This game is part of a playoff series, so its teams come from the series and can't be changed here", true);
      if (get('SELECT 1 FROM game_events WHERE game_id = ? UNION SELECT 1 FROM game_lineups WHERE game_id = ? UNION SELECT 1 FROM game_shots WHERE game_id = ? LIMIT 1', g.id, g.id, g.id)) {
        return back(res, url, "This game has a scoresheet, so its teams can't be changed. Add a new game instead, or clear the scoresheet first.", true);
      }
    }
    update('games', g.id, f);
    live.publish(g.id);
    // its video now comes from another camera, or who may watch it changed
    if ((f.camera_id || null) !== (g.camera_id || null) || ('free_video' in f && f.free_video !== g.free_video)) live.publishVideo(g.id);
    back(res, url, `Game saved${f.date !== g.date || f.time !== g.time || f.home_team_id !== g.home_team_id || f.away_team_id !== g.away_team_id ? clashes(f, g.id) : ''}`);
  } catch (e) { back(res, url, e.message, true); }
});

// ---------------------------------------------------------------------------
// Live scorekeeper console + its JSON API
// ---------------------------------------------------------------------------
router.get('/games/:id/live', (req, res) => {
  const g = games.getGame(req.params.id);
  if (!canScore(req.user, g)) throw forbid();
  const teams = st.teamsMap().map;
  res.render('admin/live', { title: 'Live Scorekeeper', g, home: teams.get(g.home_team_id), away: teams.get(g.away_team_id), layoutFull: true, infractions: require('../lib/penalties').types({ activeOnly: true }) });
});

function consoleState(gameId, user) {
  const g = games.getGame(gameId);
  const off = require('../lib/officials');
  const crew = off.crew(g.id);
  const s = getSettings();
  const teams = st.teamsMap().map;
  const lineup = all('SELECT team_id, player_id FROM game_lineups WHERE game_id = ?', g.id);
  const apGames = st.apGameCounts(g.season_id);
  const suspLib = require('../lib/suspensions');
  const suspended = suspLib.forGame(g.id);
  const suspOf = pid => { const x = suspended.find(y => y.s.player_id === pid); return x ? { note: suspLib.gameNote(x), why: x.s.infraction } : null; };
  const side = tid => {
    const t = teams.get(tid);
    return {
      id: t.id, abbr: t.abbr, city: t.city, name: t.name, color: t.primary_color, color2: t.secondary_color, logo: require('../lib/logo').teamLogoUrl(t),
      roster: st.teamRoster(g.season_id, tid).filter(p => !['released', 'traded'].includes(p.status) || lineup.some(l => l.player_id === p.id))
        .map(p => ({ id: p.id, number: p.number || '', first: p.first_name, last: p.last_name, pos: p.position, status: p.status, letter: p.letter || null, apGames: p.status === 'AP' ? (apGames.get(`${tid}:${p.id}`) || 0) : null, susp: suspOf(p.id) })),
      staffSusp: suspended.filter(x => !x.s.player_id && x.team_id === tid).map(x => ({ who: x.s.who, note: suspLib.gameNote(x), why: x.s.infraction })),
      lineup: lineup.filter(l => l.team_id === tid).map(l => l.player_id),
      // this user may add players to the team and change their jersey numbers (mayEditGameRoster)
      canRoster: !!user && mayEditGameRoster(user, g, tid),
      staff: all('SELECT id, name, role FROM staff WHERE team_id = ? ORDER BY sort_order, id', tid),
      // before puck drop: the goalie who'll start unless the scorekeeper picks another
      expectedStarter: g.status === 'scheduled' || g.status === 'postponed' ? games.defaultStarter(g, tid) : null,
    };
  };
  return {
    serverNow: Date.now(),
    game: {
      id: g.id, status: g.status, game_type: g.game_type, date: g.date, time: g.time, venue: g.venue, period: g.period, intermission: !!g.intermission,
      // to the millisecond (the website rounds to seconds), so a refresh never sets the console's running clock back
      clockRemaining: g.clock_mode === 'arena' || g.clock_remaining == null ? null
        : g.clock_running && g.clock_set_at ? Math.max(0, g.clock_remaining - (Date.now() - g.clock_set_at) / 1000) : g.clock_remaining,
      clockRunning: !!g.clock_running, periodLength: fmt.periodLengthSec(g.period || 1, g.game_type, s),
      periodLengths: Array.from({ length: Math.max(5, (g.period || 1) + 2) }, (_, i) => fmt.periodLengthSec(i || 1, g.game_type, s)),
      periodLabel: fmt.periodLabel(g.period, g.game_type), home_score: g.home_score, away_score: g.away_score, final_type: g.final_type,
      so_winner_team_id: g.so_winner_team_id, suggestedFinal: games.suggestFinalType(g), statusText: fmt.statusText(g),
      star1_id: g.star1_id, star2_id: g.star2_id, star3_id: g.star3_id, attendance: g.attendance, officials: g.officials, notes: g.notes,
      clockMode: g.clock_mode || 'run', official: !!g.official_at, officialAt: g.official_at || null,
    },
    home: side(g.home_team_id), away: side(g.away_team_id),
    // the officials: the game's crew, or everyone to choose from when it has none
    crew: crew.map(o => ({ id: o.id, name: o.name, role: o.crew_role, number: o.number || '' })),
    officials: crew.length ? [] : all('SELECT id, first_name, last_name, role FROM officials WHERE active = 1 ORDER BY last_name, first_name')
      .map(o => ({ id: o.id, name: `${o.first_name} ${o.last_name}`, role: o.role })),
    signoffs: g.status === 'final' ? Object.fromEntries(Object.entries(off.signoffs(g.id)).filter(([, x]) => x)
      .map(([k, x]) => [k, { name: x.name, title: x.title, signature: x.signature, at: x.signed_at }])) : {},
    // the reports sent about this game (on a team's own account, only the ones sent from it); never what they say
    reports: off.reports({ gameId: g.id }).filter(r => !user || user.role !== 'team' || r.created_by === user.id)
      .map(r => ({ id: r.id, kind: r.kind, about: r.about, team_id: r.team_id, reporter: r.reporter, at: r.created_at })),
    reportKinds: off.KINDS,
    // why this user may not change the result, sign the game sheet or send a report (null: they may)
    lock: user ? resultLock(user, g) : null,
    signLock: user ? sheetLock(user, g, '/signoff') : null,
    reportLock: user ? sheetLock(user, g, '/incident') : null,
    office: !!user && user.role === 'admin',
    events: all('SELECT * FROM game_events WHERE game_id = ? ORDER BY period, elapsed, id', g.id),
    shots: all('SELECT team_id, period, shots FROM game_shots WHERE game_id = ?', g.id),
    onIce: all('SELECT o.event_id, o.team_id, o.player_id FROM goal_onice o JOIN game_events e ON e.id = o.event_id WHERE e.game_id = ?', g.id),
    pstats: all('SELECT player_id, team_id, shots, toi FROM game_player_stats WHERE game_id = ?', g.id),
    apLimit: s.ap_game_limit,
    pen: require('../lib/penalties').forConsole(),
  };
}

// Signing the game sheet and sending an incident report happen once the game is final, from any
// console that can score it (a team manager's too); not for a past season's games, and reports about
// games more than two days old go to the league office.
const SHEET_PATHS = ['/signoff', '/signoff/remove', '/incident'];
function sheetLock(u, g, path) {
  if (!u || u.role === 'admin') return null;
  const cur = require('../lib/settings').currentSeason();
  if (!cur || g.season_id !== cur.id) return 'This game is from a past season. Only the league office can change it.';
  if (path === '/incident' && g.date < fmt.addDays(fmt.todayISO(getSettings().timezone), -2)) return 'Reports about older games go to the league office.';
  return null;
}

const api = express.Router({ mergeParams: true });
router.use('/api/games/:id', api);
api.use((req, res, next) => {
  try {
    const g = games.getGame(req.params.id);
    if (!canScore(req.user, g)) return res.status(403).json({ error: 'Not allowed to score this game' });
    const lock = req.method !== 'POST' ? null : SHEET_PATHS.includes(req.path) ? sheetLock(req.user, g, req.path) : req.path !== '/meta' && resultLock(req.user, g);
    if (lock) return res.status(403).json({ error: lock });
    req.game = g;
    next();
  } catch (e) { next(e); }
});
const ok = (req, res) => res.json({ state: consoleState(req.game.id, req.user) });
// The console queues changes on the device and sends each with an id. When the network drops
// after the server saved a change, the console sends it again: answer the repeat without
// saving it twice (a goal must not count double). The change and its id are saved together,
// so this holds across a restart too.
// Scoring changes only this game's season: the stats cached for other seasons stay, and this
// season's standings and stats too until the game is final (see inSeason).
let requestsSaved = 0;
const notFinal = id => () => (get('SELECT status FROM games WHERE id = ?', id) || {}).status !== 'final';
// o.roster: the change is to a team's roster (a player added, a jersey number), which the season's
// stats tables show at once, so it counts as a change to the season's results even mid-game.
const wrap = (fn, o = {}) => (req, res, next) => {
  try {
    const wasFinal = req.game.status === 'final';
    inSeason(req.game.season_id, () => {
      const gid = req.game.id;
      const rid = String(req.get('X-Request-Id') || '').slice(0, 64);
      const reply = (id, extra) => res.json(Object.assign(id ? { id, state: consoleState(gid, req.user) } : { state: consoleState(gid, req.user) }, extra));
      if (rid) {
        const done = get('SELECT event_id FROM console_requests WHERE game_id = ? AND request_id = ?', gid, rid);
        if (done) return reply(done.event_id, { repeat: true });
      }
      const id = tx(() => {
        const r = fn(req, res);
        if (rid) run('INSERT INTO console_requests (game_id, request_id, event_id, created_at) VALUES (?, ?, ?, ?)', gid, rid, typeof r === 'number' ? r : null, Date.now());
        return r;
      });
      if (rid && ++requestsSaved % 500 === 0) run('DELETE FROM console_requests WHERE created_at < ?', Date.now() - 14 * 86400e3);
      reply(typeof id === 'number' ? id : null);
    }, o.roster ? null : () => !wasFinal && notFinal(req.game.id)());
  } catch (e) { next(e); }
};

api.get('/state', (req, res) => ok(req, res));
api.post('/start', wrap(req => { games.startGame(req.game.id, { clock_mode: req.body.clock_mode }); }));
api.post('/clock', wrap(req => { games.clock(req.game.id, req.body.action, req.body.value); }));
// the new event's id comes back too, so the console can undo it
api.post('/events', wrap(req => games.addEvent(req.game.id, req.body)));
api.post('/events/:eid', wrap(req => { games.updateEvent(req.game.id, req.params.eid, req.body); }));
api.post('/events/:eid/delete', wrap(req => { games.deleteEvent(req.game.id, req.params.eid); }));
api.post('/shots', wrap(req => {
  if (req.body.delta != null) games.adjustShots(req.game.id, req.body.team_id, req.body.period, req.body.delta, req.body.player_id);
  else games.setShots(req.game.id, req.body.team_id, req.body.period, req.body.shots);
}));
api.post('/pstats', wrap(req => { games.setPlayerStats(req.game.id, req.body.player_id, req.body); }));
api.post('/starter', wrap(req => { games.setStarter(req.game.id, req.body.team_id, req.body.player_id); }));
api.post('/lineup', wrap(req => { games.setLineup(req.game.id, req.body.team_id, Array.isArray(req.body.player_ids) ? req.body.player_ids : [], req.body.added); }));
api.post('/lineup/add', wrap(req => { games.addToLineup(req.game.id, req.body.team_id, req.body.player_id); }));
// The scoresheet's own roster changes: a player added to a team (from the system, or new to the
// league) and dressed, and jersey numbers. The new player's id comes back.
const rosterGuard = req => {
  if (!mayEditGameRoster(req.user, req.game, req.body.team_id)) throw Object.assign(new Error("Only the league office, a scorekeeper or the team's own manager can change that team's players"), { status: 403 });
};
api.post('/players/add', wrap(req => {
  rosterGuard(req);
  return games.addPlayer(req.game.id, req.body.team_id, req.body, { office: req.user.role === 'admin', userId: req.user.id });
}, { roster: true }));
api.post('/numbers', wrap(req => { rosterGuard(req); games.setNumbers(req.game.id, req.body.team_id, req.body.numbers); }, { roster: true }));
// Find a player already in the system to add to a team (the scoresheet's "Add a player")
api.get('/players', (req, res) => {
  const g = req.game, tid = Number(req.query.team);
  if (tid !== g.home_team_id && tid !== g.away_team_id) return res.status(400).json({ error: 'Team is not in this game' });
  if (!mayEditGameRoster(req.user, g, tid)) return res.status(403).json({ error: "Only the league office, a scorekeeper or the team's own manager can add players to that team" });
  const likes = startsLike(req.query.q);
  if (likes.reduce((n, l) => n + l.length - 3, 0) < 2) return res.json({ players: [] });   // at least two letters typed
  const tm = st.teamsMap().map;
  const office = req.user.role === 'admin';
  const suspended = require('../lib/suspensions').suspendedPlayerIds(g.id);
  // the other team's players (its roster, or dressed for it in this game): never on both sides
  const opp = tid === g.home_team_id ? g.away_team_id : g.home_team_id;
  const otherSide = new Set(all(`SELECT player_id FROM game_lineups WHERE game_id = ? AND team_id = ?
    UNION SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? AND status NOT IN ('released', 'traded')`, g.id, opp, g.season_id, opp).map(r => r.player_id));
  const rows = all(`SELECT p.id, p.first_name, p.last_name, p.position, p.birthdate, p.hometown FROM players p
    WHERE ${likes.map(() => "words(p.first_name || ' ' || p.last_name) LIKE ?").join(' AND ')}
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE LIMIT 15`, ...likes);
  res.json({ players: rows.map(x => {
    const mine = get('SELECT number, status FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', g.season_id, tid, x.id);
    const here = !!mine && !['released', 'traded'].includes(mine.status);
    const now = here ? null : get(`SELECT team_id, status FROM roster WHERE player_id = ? AND season_id = ? AND team_id != ? AND status NOT IN ('released', 'traded') ORDER BY id DESC LIMIT 1`, x.id, g.season_id, tid);
    const last = here || now ? null : get('SELECT r.team_id, s.name FROM roster r JOIN seasons s ON s.id = r.season_id WHERE r.player_id = ? ORDER BY s.start_date DESC, r.id DESC LIMIT 1', x.id);
    const nowTeam = now ? tm.get(now.team_id) : null;
    return {
      id: x.id, first: x.first_name, last: x.last_name, pos: x.position, born: x.birthdate ? x.birthdate.slice(0, 4) : null, hometown: x.hometown || null,
      here, status: here ? mine.status : null, number: mine && mine.number ? mine.number : '',
      team: nowTeam ? nowTeam.abbr + (now.status === 'AP' ? ' (AP)' : '') : null,
      lastWith: last && tm.get(last.team_id) ? `${tm.get(last.team_id).abbr}, ${last.name}` : null,
      susp: suspended.has(x.id),
      // why this user can't add them here (null: they can)
      blocked: otherSide.has(x.id) ? `Plays for ${tm.get(opp).abbr}, the other team in this game`
        : nowTeam && !office ? `On the ${nowTeam.city} ${nowTeam.name} roster this season. Ask the league office to add them.` : null,
    };
  }) });
});
api.post('/final', wrap(req => { games.finalize(req.game.id, req.body.final_type, req.body.so_winner_team_id); }));
api.post('/reopen', wrap(req => { games.reopen(req.game.id); }));
api.post('/meta', wrap(req => { games.setMeta(req.game.id, req.body); }));
// the game sheet: a coach of each team signs, then the referee, which makes the result official
api.post('/signoff', wrap(req => { require('../lib/officials').sign(req.game.id, req.body, req.user); }));
api.post('/signoff/remove', wrap(req => { require('../lib/officials').unsign(req.game.id, req.body.side); }));
// an official's report about an incident, for the league's discipline review (the new report's id comes back)
api.post('/incident', wrap(req => require('../lib/officials').fileReport(req.game.id, req.body, req.user)));

// ---------------------------------------------------------------------------
// News
// ---------------------------------------------------------------------------
router.get('/news', (req, res) => {
  const recaps = req.query.show === 'recaps' && req.user.role === 'admin';
  const items = req.user.role === 'admin'
    ? all(`SELECT n.*, t.city, t.name AS team_name, r.game_id AS recap_game FROM news n LEFT JOIN teams t ON t.id = n.team_id LEFT JOIN recaps r ON r.news_id = n.id
      ${recaps ? 'WHERE r.game_id IS NOT NULL AND n.published = 0' : ''} ORDER BY n.published_at DESC, n.id DESC LIMIT 300`)
    : all('SELECT n.*, t.city, t.name AS team_name FROM news n LEFT JOIN teams t ON t.id = n.team_id WHERE n.team_id = ? ORDER BY published_at DESC', req.user.team_id || -1);
  res.render('admin/news', { title: 'News', items, recaps, cfg: require('../lib/recap').config(), claude: require('../lib/claude').ready() });
});
// what the site does when a game goes final (recap.js)
router.post('/news/recaps', adminOnly, (req, res) => {
  const recap = require('../lib/recap');
  const mode = recap.MODES.includes(req.body.recaps) ? req.body.recaps : 'draft';
  const writer = req.body.recap_writer === 'claude' ? 'claude' : 'template';
  setSettings({ recaps: mode, recap_writer: writer });
  const c = require('../lib/claude').ready();
  back(res, '/admin/news#recaps', writer === 'claude' && !c.ok ? `Saved. ${c.why} Until then the site writes the recaps itself.` : 'Saved', writer === 'claude' && !c.ok);
});
router.get('/news/new', (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  res.render('admin/news-form', { title: 'New Story', n: { published: 0, team_id: req.user.role === 'team' ? req.user.team_id : null, published_at: fmt.nowLocal(getSettings().timezone).replace(' ', 'T').slice(0, 16), author: req.user.name || '' } });
});
function newsFields(req, current = {}) {
  const b = req.body;
  const teamId = req.user.role === 'admin' ? (Number(b.team_id) || null) : req.user.team_id;
  const pub = str(b.published_at).replace('T', ' ');
  return {
    title: str(b.title), summary: nul(b.summary), body: str(b.body), team_id: teamId, author: nul(b.author),
    featured: req.user.role === 'admin' && b.featured ? 1 : 0,
    published: b.publish === '1' || b.publish === '0' ? Number(b.publish) : b.published ? 1 : (current.published || 0),
    published_at: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(pub) ? (pub.length === 16 ? pub + ':00' : pub) : fmt.nowLocal(getSettings().timezone),
    image_url: imageField(req, 'image_url', current.image_url),
  };
}
router.post('/news', upload.any(), (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  const f = newsFields(req);
  if (!f.title) return back(res, '/admin/news/new', 'Title is required', true);
  let slug = fmt.slugify(f.title);
  if (get('SELECT id FROM news WHERE slug = ?', slug)) slug += '-' + Date.now().toString(36);
  const id = insert('news', { ...f, slug });
  back(res, `/admin/news/${id}`, storyMessage(f));
});
// what saving a story did: on the site now, later, or not at all
function storyMessage(f) {
  if (!f.published) return "Draft saved. It isn't on the site yet: use Preview to see it.";
  if (f.published_at > fmt.nowLocal(getSettings().timezone)) return `Story scheduled: it appears on the site ${fmt.fmtDate(f.published_at.slice(0, 10), 'medium')} at ${fmt.fmtTime(f.published_at.slice(11, 16))}`;
  return 'Story published';
}
router.get('/news/:id', (req, res) => {
  const n = get('SELECT * FROM news WHERE id = ?', Number(req.params.id));
  if (!n) throw notFound();
  if (req.user.role !== 'admin' && n.team_id !== req.user.team_id) throw forbid();
  res.render('admin/news-form', { title: 'Edit Story', n: { ...n, published_at: String(n.published_at).replace(' ', 'T').slice(0, 16) } });
});
router.post('/news/:id', upload.any(), (req, res) => {
  const n = get('SELECT * FROM news WHERE id = ?', Number(req.params.id));
  if (!n) throw notFound();
  if (req.user.role !== 'admin' && n.team_id !== req.user.team_id) throw forbid();
  if (req.body.action === 'delete') { run('DELETE FROM news WHERE id = ?', n.id); return back(res, '/admin/news', 'Story deleted'); }
  const f = newsFields(req, n);
  if (!f.title) return back(res, `/admin/news/${n.id}`, 'Title is required', true);
  update('news', n.id, f);
  back(res, `/admin/news/${n.id}`, n.published && f.published && f.published_at <= fmt.nowLocal(getSettings().timezone) ? 'Story saved' : storyMessage(f));
});

// ---------------------------------------------------------------------------
// Sponsors
// ---------------------------------------------------------------------------
router.get('/sponsors', (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  const items = req.user.role === 'admin'
    ? all('SELECT sp.*, t.city, t.name AS team_name FROM sponsors sp LEFT JOIN teams t ON t.id = sp.team_id ORDER BY sp.team_id IS NOT NULL, t.city, sp.sort_order, sp.name')
    : all('SELECT * FROM sponsors WHERE team_id = ? ORDER BY sort_order, name', req.user.team_id || -1);
  res.render('admin/sponsors', { title: 'Sponsors', items });
});
router.post('/sponsors', upload.any(), (req, res) => {
  if (req.user.role === 'scorekeeper') throw forbid();
  const teamId = req.user.role === 'admin' ? (Number(req.body.team_id) || null) : req.user.team_id;
  const id = Number(req.body.id);
  if (id) {
    const sp = get('SELECT * FROM sponsors WHERE id = ?', id);
    if (!sp || (req.user.role !== 'admin' && sp.team_id !== req.user.team_id)) throw forbid();
    if (req.body.action === 'delete') { run('DELETE FROM sponsors WHERE id = ?', id); return back(res, '/admin/sponsors', 'Sponsor removed'); }
    update('sponsors', id, { name: str(req.body.name) || sp.name, url: webUrl(req.body.url), tier: nul(req.body.tier), sort_order: Number(req.body.sort_order) || 0, logo_url: imageField(req, 'logo_url', sp.logo_url), team_id: teamId });
    return back(res, '/admin/sponsors', 'Sponsor saved');
  }
  if (!str(req.body.name)) return back(res, '/admin/sponsors', 'Sponsor name is required', true);
  insert('sponsors', { name: str(req.body.name), url: webUrl(req.body.url), tier: nul(req.body.tier), sort_order: Number(req.body.sort_order) || 0, logo_url: imageField(req, 'logo_url', null), team_id: teamId });
  back(res, '/admin/sponsors', 'Sponsor added');
});

// ---------------------------------------------------------------------------
// Users & account
// ---------------------------------------------------------------------------
router.get('/users', adminOnly, (req, res) => {
  // league staff only: fans have their own page (Fan Accounts)
  res.render('admin/users', {
    title: 'Users', users: all("SELECT u.*, t.city, t.name AS team_name FROM users u LEFT JOIN teams t ON t.id = u.team_id WHERE u.role != 'fan' ORDER BY u.role, u.email"),
    fans: get("SELECT COUNT(*) AS n FROM users WHERE role = 'fan'").n,
    rules: twostep.RULES, rule: twostep.RULES[getSettings().totp_required] ? getSettings().totp_required : '', meOn: !!req.user.totp_on, needs: twostep.required,
  });
});
router.post('/users', adminOnly, async (req, res) => {
  const b = req.body;
  const role = ['admin', 'team', 'scorekeeper'].includes(b.role) ? b.role : 'scorekeeper';
  const id = Number(b.id);
  if (id) {
    if (b.action === 'delete') {
      if (id === req.user.id) return back(res, '/admin/users', "You can't delete yourself", true);
      try {
        await require('../lib/passes').endSubscriptions(id);   // a monthly pass bought before: it isn't charged again
      } catch (e) {
        return back(res, '/admin/users', `The user wasn't deleted: their monthly pass couldn't be stopped at Stripe (${e.message}).`, true);
      }
      run('DELETE FROM users WHERE id = ?', id);
      return back(res, '/admin/users', 'User deleted');
    }
    const f = { name: nul(b.name), role, team_id: role === 'team' ? Number(b.team_id) || null : null };
    if (id === req.user.id && role !== 'admin') return back(res, '/admin/users', "You can't remove your own admin access", true);
    if (role === 'team' && !f.team_id) return back(res, '/admin/users', 'Pick the team this manager runs', true);
    if (str(b.password)) { if (str(b.password).length < 8) return back(res, '/admin/users', 'Passwords must be at least 8 characters', true); f.password_hash = hashPassword(str(b.password)); }
    update('users', id, f);
    if (f.password_hash) endSessions(id, id === req.user.id ? req : null);   // the old password stops working everywhere
    return back(res, '/admin/users', 'User saved');
  }
  const email = str(b.email).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return back(res, '/admin/users', 'A valid email is required', true);
  if (str(b.password).length < 8) return back(res, '/admin/users', 'Passwords must be at least 8 characters', true);
  if (get('SELECT id FROM users WHERE lower(email) = ?', email)) return back(res, '/admin/users', 'That email already has an account', true);
  if (role === 'team' && !Number(b.team_id)) return back(res, '/admin/users', 'Pick the team this manager runs', true);
  insert('users', { email, name: nul(b.name), role, team_id: role === 'team' ? Number(b.team_id) || null : null, password_hash: hashPassword(str(b.password)) });
  back(res, '/admin/users', 'User created');
});

router.get('/account', (req, res) => res.render('admin/account', { title: 'My Account', al: require('../lib/notify').forAccount(req.user.id), two: twostep.status(req.user.id), twoRule: twostep.RULES[getSettings().totp_required] ? getSettings().totp_required : '' }));
router.post('/account', async (req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!(await checkPassword(str(req.body.current), u.password_hash))) return back(res, '/admin/account', 'Current password is incorrect', true);
  if (str(req.body.password).length < 8) return back(res, '/admin/account', 'New password must be at least 8 characters', true);
  update('users', u.id, { password_hash: hashPassword(str(req.body.password)), name: nul(req.body.name) || u.name });
  endSessions(u.id, req);   // other devices signed in with the old password are signed out
  back(res, '/admin/account', 'Password updated. Other devices were signed out.');
});

// ---------------------------------------------------------------------------
// Widgets & API docs
// ---------------------------------------------------------------------------
router.get('/widgets', (req, res) => {
  const origin = `${req.protocol}://${req.get('host')}`;
  res.render('admin/widgets', { title: 'Widgets, Team Sites & API', origin });
});

router.use((req, res, next) => next(notFound()));

module.exports = router;
module.exports.consoleState = consoleState;
