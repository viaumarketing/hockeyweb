'use strict';
// Admin: season awards (naming winners, the award list) and how the records count. The league
// office's (admins) alone.
const express = require('express');
const { all, get } = require('../db');
const { requireRole } = require('../lib/auth');
const { getSettings, setSettings, currentSeason, allSeasons } = require('../lib/settings');
const aw = require('../lib/awards');
const st = require('../lib/stats');
const { back, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');

function seasonOf(req) {
  const id = Number(req.query.season || (req.body && req.body.season_id));
  return (id && get('SELECT * FROM seasons WHERE id = ?', id)) || currentSeason();
}
const urlFor = (season, hash = '') => `/admin/awards${season ? '?season=' + season.id : ''}${hash}`;

router.get('/awards', adminOnly, (req, res) => {
  const season = seasonOf(req);
  const types = aw.types({ retired: true });
  const shown = season ? aw.forSeason(season.id) : [];
  // every award given now, and a retired one with winners that season
  const rows = types.filter(t => t.active || shown.some(a => a.type.id === t.id)).map(t => {
    const a = shown.find(x => x.type.id === t.id) || { winners: [], decided: false, from: 'office' };
    return { type: t, ...a, kind: t.auto ? aw.AUTO[t.auto].winner : t.winner };
  });
  const roster = season ? all(`SELECT r.team_id, r.number, p.id, p.first_name, p.last_name, p.position FROM roster r JOIN players p ON p.id = r.player_id
    WHERE r.season_id = ? ORDER BY p.last_name, p.first_name`, season.id) : [];
  const teams = season ? [...st.seasonTeamIds(season.id)].map(id => st.teamsMap().map.get(id)).filter(Boolean).sort((a, b) => a.city.localeCompare(b.city)) : [];
  const byTeam = teams.map(t => ({ team: t, players: roster.filter(r => r.team_id === t.id) })).filter(x => x.players.length);
  res.render('admin/awards', {
    title: 'Awards & Records', aseason: season, seasons: allSeasons(), rows, types, byTeam, teams,
    AUTO: aw.AUTO, WINNERS: aw.WINNERS, complete: getSettings().history_complete === '1',
  });
});

// name a winner
router.post('/awards/winners', adminOnly, (req, res) => {
  const season = seasonOf(req);
  attempt(res, urlFor(season, `#award-${Number(req.body.award_type_id) || ''}`), () => {
    const b = req.body;
    // a player is chosen with their team that season: "player:team"
    const [pid, tid] = String(b.player || '').split(':').map(Number);
    aw.name({ ...b, season_id: season && season.id, player_id: pid || b.player_id, team_id: tid || b.team_id }, req.user.id);
    const t = aw.getType(b.award_type_id);
    back(res, urlFor(season, `#award-${t.id}`), `${t.name}: winner named`);
  });
});

router.post('/awards/winners/:id/delete', adminOnly, (req, res) => {
  const season = seasonOf(req);
  attempt(res, urlFor(season), () => {
    const a = aw.unname(req.params.id);
    const t = aw.getType(a.award_type_id);
    back(res, urlFor(season, `#award-${a.award_type_id}`), `${t ? t.name : 'Award'}: winner removed${t && t.auto ? '. The stats decide it again' : ''}`);
  });
});

// the award list
router.post('/awards/types', adminOnly, (req, res) => {
  const season = seasonOf(req);
  attempt(res, urlFor(season, '#add-award'), () => {
    const b = req.body;
    // "Decided by": the league office naming a player, team or person, or one of the stats
    const by = String(b.by || 'player');
    const id = aw.saveType({ name: b.name, description: b.description, sort_order: b.sort_order, auto: by.startsWith('auto:') ? by.slice(5) : null, winner: by });
    back(res, urlFor(season, '#award-list'), `${aw.getType(id).name} added`);
  });
});

router.post('/awards/types/:id', adminOnly, (req, res) => {
  const season = seasonOf(req);
  attempt(res, urlFor(season, '#award-list'), () => {
    if (req.body.action === 'delete') {
      const t = aw.deleteType(req.params.id);
      return back(res, urlFor(season, '#award-list'), `${t.name} deleted, with its winners`);
    }
    const id = aw.saveType({ name: req.body.name, description: req.body.description, sort_order: req.body.sort_order, active: !!req.body.active }, req.params.id);
    back(res, urlFor(season, '#award-list'), `${aw.getType(id).name} saved`);
  });
});

// how career totals count
router.post('/awards/records', adminOnly, (req, res) => {
  setSettings({ history_complete: req.body.history_complete ? '1' : '0' });
  back(res, urlFor(seasonOf(req), '#records'), req.body.history_complete
    ? 'Saved: career totals count every game, and every player gets milestones'
    : 'Saved: milestones are for players who joined after the first season on the site');
});

module.exports = router;
