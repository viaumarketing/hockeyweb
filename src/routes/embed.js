'use strict';
// Embeddable widgets (iframes) so teams and media partners can show live league data on any website.
const express = require('express');
const { all } = require('../db');
const st = require('../lib/stats');
const { helpers } = require('./public');

const router = express.Router();

router.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', 'frame-ancestors *');
  res.locals.L = `${req.protocol}://${req.get('host')}`;
  res.locals.LG = res.locals.L;
  res.locals.compactEmbed = req.query.compact === '1';
  next();
});

function teamParam(req) {
  return req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
}

router.get('/scoreboard', (req, res) => {
  const team = teamParam(req);
  let games = helpers.tickerGames(res.locals.currentSeasonId, res.locals.today);
  if (team) games = games.filter(g => g.home_team_id === team.id || g.away_team_id === team.id);
  res.render('embed/widget', { view: 'scoreboard', title: 'Scoreboard', games: helpers.cards(games, res.locals.currentSeasonId), team });
});

router.get('/standings', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  const sd = st.standings(sid);
  const team = teamParam(req);
  let groups = sd.byDivision;
  if (req.query.division) groups = groups.filter(g => g.name.toLowerCase().startsWith(String(req.query.division).toLowerCase()));
  if (req.query.view === 'league') groups = [{ name: 'League Standings', rows: sd.rows }];
  res.render('embed/widget', { view: 'standings', title: 'Standings', sd, groups, team });
});

router.get('/schedule', (req, res) => {
  const team = teamParam(req);
  const sid = res.locals.season ? res.locals.season.id : 0;
  const limit = Math.min(30, Number(req.query.limit) || 8);
  const all_ = st.scheduleFor(sid, { teamId: team && team.id });
  const upcoming = all_.filter(g => g.status !== 'final' && g.date >= res.locals.today).slice(0, limit);
  const recent = all_.filter(g => g.status === 'final').slice(-Math.ceil(limit / 2)).reverse();
  res.render('embed/widget', { view: 'schedule', title: 'Schedule', upcoming: helpers.cards(upcoming, sid), recent: helpers.cards(recent, sid), team });
});

router.get('/leaders', (req, res) => {
  const sid = res.locals.season ? res.locals.season.id : 0;
  res.render('embed/widget', { view: 'leaders', title: 'League Leaders', leaders: st.leaders(sid, 5), team: null });
});

router.get('/news', (req, res) => {
  const team = teamParam(req);
  res.render('embed/widget', { view: 'news', title: 'News', items: helpers.newsList({ teamId: team && team.id, limit: Math.min(12, Number(req.query.limit) || 4) }), team });
});

module.exports = router;
