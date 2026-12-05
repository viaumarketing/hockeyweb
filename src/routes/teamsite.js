'use strict';
// Team websites: every club gets a branded site (at /sites/:slug, a subdomain or its own domain)
// powered by the same live league data.
const express = require('express');
const { all, get } = require('../db');
const st = require('../lib/stats');
const { getSettings } = require('../lib/settings');
const { helpers } = require('./public');

const router = express.Router({ mergeParams: true });

router.use((req, res, next) => {
  const team = st.teamsMap().bySlug.get(req.params.slug);
  if (!team) return next('router');
  const s = getSettings();
  const base = req.teamHost ? '' : `/sites/${team.slug}`;
  let leagueUrl = '';
  if (req.teamHost) {
    leagueUrl = (s.site_url || (s.base_domain ? `https://${s.base_domain}` : '')).replace(/\/$/, '');
  }
  const seasonId = res.locals.season ? res.locals.season.id : 0;
  Object.assign(res.locals, {
    siteTeam: team, base, L: base, LG: leagueUrl,
    teamSponsors: helpers.sponsors(team.id),
    ticker: () => helpers.cards(helpers.tickerGames(res.locals.currentSeasonId, res.locals.today), res.locals.currentSeasonId),
  });
  req.siteTeam = team;
  req.seasonId = seasonId;
  // games, players and league stories are pages of the league site too: search engines are told which to list
  res.locals.leaguePage = p => `${leagueUrl || res.locals.origin}${p}`;
  next();
});

// a team's own domain gets its own robots.txt (the league site lists the pages in its sitemap)
router.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /admin\nDisallow: /login\nDisallow: /*?fragment=\n'));

router.get('/', (req, res) => {
  const team = req.siteTeam;
  const data = helpers.teamPageData(team, req.seasonId, res.locals.today);
  const sd = st.standings(req.seasonId);
  const div = sd.byDivision.find(d => d.rows.some(r => r.team.id === team.id));
  const upcoming = data.games.filter(g => g.status === 'scheduled' && g.date >= res.locals.today).slice(0, 5);
  res.render('teamsite/home', {
    title: '', ...data, sd, divRows: div ? div.rows : sd.rows, upcoming,
    teamNews: helpers.newsList({ teamId: team.id, limit: 6 }),
    leagueNews: helpers.newsList({ leagueOnly: true, limit: 3 }),
  });
});

router.get('/schedule', (req, res) => {
  const team = req.siteTeam;
  res.render('teamsite/page', {
    view: 'schedule', title: 'Schedule', heading: 'Schedule & Results', seasonPicker: true,
    icsLink: `${res.locals.LG}/teams/${team.slug}/schedule.ics`,
    games: helpers.cards(st.scheduleFor(req.seasonId, { teamId: team.id }), req.seasonId),
  });
});

router.get('/roster', (req, res) => {
  const team = req.siteTeam;
  const data = helpers.teamPageData(team, req.seasonId, res.locals.today);
  res.render('teamsite/page', { view: 'roster', title: 'Roster', heading: 'Roster', seasonPicker: true, ...data });
});

router.get('/stats', (req, res) => {
  const team = req.siteTeam;
  const data = helpers.teamPageData(team, req.seasonId, res.locals.today);
  res.render('teamsite/page', { view: 'stats', title: 'Stats', heading: 'Team Statistics', seasonPicker: true, ...data });
});

router.get('/standings', (req, res) => {
  const sd = st.standings(req.seasonId);
  res.render('teamsite/page', { view: 'standings', title: 'Standings', heading: 'Standings', seasonPicker: true, sd, cut: require('../lib/playoffs').cutFor('division', sd.hasConferences) });
});

router.get('/news', (req, res) => {
  res.render('teamsite/page', { view: 'news', title: 'News', heading: 'News', items: helpers.newsList({ teamId: req.siteTeam.id, limit: 30 }) });
});

router.get('/news/:slug', (req, res, next) => {
  const n = helpers.storyFor(req, req.params.slug);
  if (!n) return next();
  if (n.preview) res.set('Cache-Control', 'no-store');
  const team = n.team_id ? st.teamsMap().map.get(n.team_id) : null;
  res.render('public/article', { title: n.title, ...helpers.storyMeta(n), canonical: res.locals.leaguePage(`/news/${n.slug}`), n, team, more: helpers.newsList({ teamId: req.siteTeam.id, limit: 5 }).filter(x => x.id !== n.id).slice(0, 4) });
});

router.get('/transactions', (req, res) => {
  res.render('teamsite/page', { view: 'moves', title: 'Transactions', heading: 'Transactions & Draft', ...require('./public-moves').teamMoves(req.siteTeam.id) });
});

router.get('/about', (req, res) => {
  res.render('teamsite/page', { view: 'about', title: 'Team Info', heading: 'Team Info', sub: req.siteTeam.arena || '', staff: require('../lib/suspensions').decorateStaff(all('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order, id', req.siteTeam.id), { publicOnly: true }) });
});

router.get('/games/:id/video', (req, res, next) => helpers.videoPanel(req, res, next));
router.get('/games/:id/share.png', require('../lib/share').serve('wide'));
router.get('/games/:id/square.png', require('../lib/share').serve('square'));
router.get('/games/:id', (req, res, next) => {
  if (req.query.fragment) return helpers.gameBox(req, res, next);
  const data = helpers.gamePageData(req.params.id);
  if (!data) return next();
  if (req.user) res.set('Cache-Control', 'private, no-store');
  res.render('public/game', { ...data, canonical: res.locals.leaguePage(`/games/${data.g.id}`), watch: helpers.gameVideo(req, data.g) });
});

router.get('/players/:id', (req, res, next) => {
  const data = helpers.playerPageData(req.params.id, req.seasonId);
  if (!data) return next();
  res.render('public/player', { ...data, canonical: res.locals.leaguePage(`/players/${data.p.id}`) });
});

module.exports = router;
