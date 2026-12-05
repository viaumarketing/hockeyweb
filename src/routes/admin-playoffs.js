'use strict';
// Admin: the playoff format (who qualifies, seeding, rounds) and running the playoffs:
// start them from the standings, create each round from the winners, undo a round.
const express = require('express');
const { get } = require('../db');
const { requireRole } = require('../lib/auth');
const { currentSeason, allSeasons } = require('../lib/settings');
const po = require('../lib/playoffs');
const { back, str, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');

function seasonOf(req) {
  const id = Number(req.query.season || req.body && req.body.season);
  return (id && get('SELECT * FROM seasons WHERE id = ?', id)) || currentSeason();
}
const urlFor = season => `/admin/playoffs${season ? '?season=' + season.id : ''}`;

router.get('/playoffs', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const format = po.getFormat();
  const p = season ? po.plan(season.id, format) : null;
  const b = season ? po.bracket(season.id) : null;
  res.render('admin/playoffs', {
    title: 'Playoffs', pseason: season, seasons: allSeasons(), format, p, b,
    first: p && !b ? po.firstRound(p) : [],
    legacy: season ? get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND game_type = 'playoff' AND series_id IS NULL", season.id).n : 0,
    remaining: season ? get("SELECT COUNT(*) AS n FROM games WHERE season_id = ? AND game_type = 'regular' AND status = 'scheduled'", season.id).n : 0,
    startDate: season ? po.suggestedStart(season.id) : '',
    teamsByRank: p ? p.sd.rows.map(r => r.team) : [],
    po, describe: po.describe,
  });
});

router.post('/playoffs/format', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const b = req.body;
  const last = v => (Array.isArray(v) ? v[v.length - 1] : v);
  const rounds = [];
  for (let i = 0; i < 8 && (`round_${i}_name` in b); i++) rounds.push({ name: str(b[`round_${i}_name`]), best_of: Number(b[`round_${i}_best_of`]) });
  const cur = po.getFormat();
  // Names left at their default are stored blank, so they follow the format when it changes
  // (e.g. "Division Semifinals" becomes "Quarterfinals" for a league-wide bracket).
  if (season) {
    const old = po.plan(season.id, cur);
    const defs = po.defaultRounds(old, old.scope);
    rounds.forEach((r, i) => { if (defs[i] && r.name === defs[i].name) r.name = ''; });
  }
  const keep = k => (b[k] != null && b[k] !== '' ? b[k] : cur[k]);   // hidden fields keep their saved value
  po.saveFormat({
    qualify: b.qualify, per_group: keep('per_group'), total: keep('total'), wildcards: keep('wildcards'), bracket: b.bracket,
    winners_first: last(b.winners_first) === '1', reseed: last(b.reseed) === '1', home: b.home, rounds,
  });
  back(res, urlFor(season), 'Playoff format saved');
});

const roundOpts = b => ({ start_date: str(b.start_date), gap: b.gap, time: str(b.time), schedule: b.schedule === '1' });

router.post('/playoffs/start', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const url = urlFor(season);
  attempt(res, url, () => {
    const overrides = {};
    for (const [k, v] of Object.entries(req.body)) { const m = k.match(/^seed_(\d+)_(\d+)$/); if (m && v) overrides[`${m[1]}:${m[2]}`] = Number(v); }
    const r = po.start(season.id, { ...roundOpts(req.body), overrides });
    back(res, url, `The playoffs have started${r.games ? `: ${r.games} games added to the schedule` : ''}`);
  });
});

router.post('/playoffs/next', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const url = urlFor(season);
  attempt(res, url, () => {
    const r = po.nextRound(season.id, { ...roundOpts(req.body), name: str(req.body.name), best_of: req.body.best_of });
    back(res, url, `Round created: ${r.series} series${r.games ? `, ${r.games} games added to the schedule` : ''}`);
  });
});

router.post('/playoffs/undo', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const url = urlFor(season);
  attempt(res, url, () => {
    const r = po.undoRound(season.id);
    back(res, url, r.round <= 1 ? 'The playoffs were reset. You can start them again.' : `Round ${r.round} was removed`);
  });
});

module.exports = router;
