'use strict';
// Admin: the change history (history.js): who changed a score, a roster, a suspension, and when.
// The league office's (admins) alone.
const express = require('express');
const { get } = require('../db');
const { requireRole } = require('../lib/auth');
const { getSettings } = require('../lib/settings');
const fmt = require('../lib/format');
const st = require('../lib/stats');
const history = require('../lib/history');

const router = express.Router();
const adminOnly = requireRole('admin');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const id = v => (/^\d{1,12}$/.test(String(v || '')) ? Number(v) : null);

router.get('/history', adminOnly, (req, res) => {
  const q = req.query, tz = getSettings().timezone;
  const f = {
    area: history.AREAS[q.area] ? q.area : '', user: id(q.user),
    game: id(q.game), player: id(q.player), team: id(q.team), suspension: id(q.suspension),
    from: DATE.test(q.from || '') ? q.from : '', to: DATE.test(q.to || '') ? q.to : '',
  };
  const page = history.list({
    ...f, before: id(q.before),
    from: f.from ? fmt.zonedEpoch(f.from, '00:00', tz) : null,
    to: f.to ? fmt.zonedEpoch(fmt.addDays(f.to, 1), '00:00', tz) : null,
  });
  // the one thing it's the history of, when it is: a game, a player, a team or a suspension
  let about = null;
  if (f.game) {
    const g = get('SELECT * FROM games WHERE id = ?', f.game);
    const tm = st.teamsMap().map;
    about = g ? { text: `${(tm.get(g.away_team_id) || {}).abbr || '?'} at ${(tm.get(g.home_team_id) || {}).abbr || '?'}, ${fmt.fmtDate(g.date, 'medium')}`, link: `/admin/games/${g.id}` } : { text: `a game since deleted (#${f.game})` };
  } else if (f.player) {
    const p = get('SELECT id, first_name, last_name FROM players WHERE id = ?', f.player);
    about = p ? { text: `${p.first_name} ${p.last_name}`, link: `/admin/players/${p.id}` } : { text: 'a player since deleted' };
  } else if (f.team) {
    const t = st.teamsMap().map.get(f.team);
    about = t ? { text: `the ${t.city} ${t.name}`, link: `/admin/teams/${t.id}` } : { text: 'a team since deleted' };
  } else if (f.suspension) {
    const s = get('SELECT id, person_name FROM suspensions WHERE id = ?', f.suspension);
    about = s ? { text: `${s.person_name}'s suspension`, link: `/admin/suspensions/${s.id}` } : { text: 'a suspension since deleted' };
  }
  const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
  res.render('admin/history', {
    title: 'Change history', f, page, about, areas: history.AREAS, people: history.people(),
    nextUrl: page.next ? `/admin/history?${qs({ ...f, before: page.next })}` : null,
    // the same filters without the game, player, team or suspension
    allUrl: `/admin/history?${qs({ area: f.area, user: f.user, from: f.from, to: f.to })}`,
  });
});

module.exports = router;
