'use strict';
// Public pages for player movement and discipline: the live draft board, trades (transactions), player lists
// and suspensions.
const express = require('express');
const { all, get } = require('../db');
const st = require('../lib/stats');
const draft = require('../lib/draft');
const trades = require('../lib/trades');
const lists = require('../lib/lists');
const suspensions = require('../lib/suspensions');

const router = express.Router();
function notFound() { const e = new Error("We couldn't find that page."); e.status = 404; return e; }

// ---------- draft ----------
function publicDrafts() {
  return draft.allDrafts().filter(d => d.public);
}

router.get('/draft', (req, res) => {
  const drafts = publicDrafts();
  if (drafts.length === 1) return res.redirect(`/draft/${drafts[0].slug}`);
  res.render('public/drafts', { title: 'Draft', drafts, STATUS: draft.STATUS });
});

router.get('/draft/:slug', (req, res, next) => {
  const d = draft.bySlug(req.params.slug);
  if (!d || !d.public) return next(notFound());
  const b = draft.board(d.id);
  const view = req.query.view === 'team' ? 'team' : 'round';
  res.set('Cache-Control', 'no-store');
  if (req.query.fragment === 'board') return res.render('public/_draftboard', { b, view });
  res.render('public/draft', { title: d.name, d, b, view, others: publicDrafts().filter(x => x.id !== d.id), STATUS: draft.STATUS });
});

// ---------- transactions: roster moves and approved trades ----------
router.get('/transactions', (req, res) => {
  const team = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  const rows = trades.listTrades({ teamId: team ? team.id : null, status: ['approved'], limit: 150 });
  const season = res.locals.season;
  const roster = require('../lib/moves').list({ seasonId: season ? season.id : null, teamId: team ? team.id : null, limit: 300 });
  // waivers from the lists shown on the website (cancelled ones were mistakes put right)
  const W = require('../lib/waivers');
  W.process();
  const waiverRows = W.list({ statuses: ['on', 'decide', 'claimed', 'cleared'], seasonId: season ? season.id : null, teamId: team ? team.id : null, publicOnly: true, limit: 150 });
  res.render('public/transactions', { title: 'Transactions', description: `Roster moves, waivers and trades${team ? ' for the ' + team.city + ' ' + team.name : ''}${season ? ', ' + season.name : ''}.`, rows, roster, team, waiverRows });
});

// ---------- player lists ----------
router.get('/lists', (req, res) => {
  const ls = lists.allLists().filter(l => l.public).map(l => {
    const c = lists.counts(l.id);
    return { ...l, total: [...c.values()].reduce((a, b) => a + b, 0) };
  });
  if (ls.length === 1) return res.redirect(`/lists/${ls[0].slug}`);
  res.render('public/lists', { title: 'Player Lists', ls });
});

router.get('/lists/:slug', (req, res, next) => {
  const l = lists.getListBySlug(req.params.slug);
  if (!l || !l.public) return next(notFound());
  const team = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  const entries = lists.entries(l.id, team ? team.id : null);
  const groups = [];
  for (const e of entries) {
    let g = groups.find(x => x.team.id === e.team_id);
    if (!g) groups.push(g = { team: st.teamsMap().map.get(e.team_id), entries: [] });
    g.entries.push(e);
  }
  res.render('public/list', { title: l.name, l, groups, team, others: lists.allLists().filter(x => x.public && x.id !== l.id) });
});

// ---------- suspensions ----------
router.get('/suspensions', (req, res) => {
  const team = req.query.team ? st.teamsMap().bySlug.get(String(req.query.team)) : null;
  const rows = suspensions.list({ teamId: team ? team.id : null, publicOnly: true });
  const game = id => (id ? st.decorateGames([get('SELECT * FROM games WHERE id = ?', id)].filter(Boolean))[0] || null : null);
  const current = rows.filter(s => s.current).map(s => ({ ...s, incident: game(s.game_id), nextGame: s.upcomingGames[0] ? game(s.upcomingGames[0].id) : null }));
  const season = res.locals.season;
  const past = rows.filter(s => !s.current && (!season || s.season_id === season.id)).slice(0, 100).map(s => ({ ...s, incident: game(s.game_id) }));
  res.render('public/suspensions', { title: 'Suspensions', team, current, past });
});

// Team page data used by the team website's "Transactions" page
function teamMoves(teamId) {
  return {
    teamTrades: trades.listTrades({ teamId, status: ['approved'], limit: 40 }),
    teamMovesList: require('../lib/moves').list({ seasonId: (require('../lib/settings').currentSeason() || {}).id, teamId, limit: 60 }),
    teamWaivers: require('../lib/waivers').list({ statuses: ['on', 'decide', 'claimed', 'cleared'], teamId, seasonId: (require('../lib/settings').currentSeason() || {}).id, publicOnly: true, limit: 40 }),
    teamPicks: draft.teamPicks(teamId),
    teamLists: lists.allLists().filter(l => l.public).map(l => ({ list: l, entries: lists.entries(l.id, teamId) })).filter(x => x.entries.length),
    liveDrafts: all("SELECT * FROM drafts WHERE public = 1 AND status IN ('live', 'paused')"),
  };
}

module.exports = router;
module.exports.teamMoves = teamMoves;
