'use strict';
// Admin: league rules the league edits itself — penalty types (lengths and infractions)
// and how the standings are ranked (points and tiebreakers).
const express = require('express');
const { requireRole } = require('../lib/auth');
const { setSettings, currentSeason } = require('../lib/settings');
const pen = require('../lib/penalties');
const st = require('../lib/stats');
const clinch = require('../lib/clinch');
const { update } = require('../db');
const { back, str, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');

// ---------------------------------------------------------------------------
// Penalty types
// ---------------------------------------------------------------------------
router.get('/rules/penalties', adminOnly, (req, res) => {
  const u = pen.usage();
  res.render('admin/rules-penalties', {
    title: 'Penalty Types',
    classes: pen.classes().map(c => ({ ...c, used: u.byClass.get(c.id) || 0 })),
    types: pen.types().map(t => ({ ...t, used: u.byName.get(t.name.toLowerCase()) || 0 })),
  });
});

// Rows come in as <prefix>_<id>_<field>, and <prefix>_new_<field> for the blank "add" row.
function rowsFrom(b, prefix, fields, required) {
  const ids = new Set();
  for (const k of Object.keys(b)) { const m = k.match(new RegExp(`^${prefix}_(\\d+|new)_`)); if (m) ids.add(m[1]); }
  const rows = [];
  for (const id of ids) {
    const r = { id: id === 'new' ? null : Number(id) };
    for (const f of fields) r[f] = b[`${prefix}_${id}_${f}`];
    if (id === 'new' && !str(Array.isArray(r[required]) ? r[required][0] : r[required])) continue;   // blank add row
    if (id === 'new') r.active = '1';
    rows.push(r);
  }
  return rows;
}

router.post('/rules/penalties/classes', adminOnly, (req, res) => {
  const url = '/admin/rules/penalties';
  attempt(res, url, () => {
    pen.saveClasses(rowsFrom(req.body, 'c', ['name', 'minutes', 'power_play', 'review', 'active'], 'name'));
    back(res, url, 'Penalty lengths saved');
  });
});
router.post('/rules/penalties/classes/:id/delete', adminOnly, (req, res) => {
  const url = '/admin/rules/penalties';
  attempt(res, url, () => { pen.deleteClass(req.params.id); back(res, url, 'Penalty length deleted'); });
});
router.post('/rules/penalties/types', adminOnly, (req, res) => {
  const url = '/admin/rules/penalties';
  attempt(res, url, () => {
    pen.saveTypes(rowsFrom(req.body, 't', ['name', 'class_id', 'review', 'active'], 'name'));
    back(res, url, 'Infractions saved');
  });
});
router.post('/rules/penalties/types/:id/delete', adminOnly, (req, res) => {
  const url = '/admin/rules/penalties';
  attempt(res, url, () => { pen.deleteType(req.params.id); back(res, url, 'Infraction deleted'); });
});
router.post('/rules/penalties/defaults', adminOnly, (req, res) => {
  // Add back any default infraction or length that was deleted (nothing is changed or removed).
  const url = '/admin/rules/penalties';
  attempt(res, url, () => {
    const haveC = new Set(pen.classes().map(c => c.name.toLowerCase()));
    const missingC = pen.DEFAULT_CLASSES.filter(([n]) => !haveC.has(n.toLowerCase())).map(([name, minutes, pp, review]) => ({ name, minutes, power_play: pp ? '1' : '0', review: review ? '1' : '0', active: '1' }));
    if (missingC.length) pen.saveClasses(missingC);
    const byName = new Map(pen.classes().map(c => [c.name.toLowerCase(), c.id]));
    const haveT = new Set(pen.types().map(t => t.name.toLowerCase()));
    const missingT = pen.DEFAULT_TYPES.filter(([n]) => !haveT.has(n.toLowerCase())).map(([name, cls, review]) => ({ name, class_id: byName.get(cls.toLowerCase()) || '', review: review ? '1' : '0', active: '1' }));
    if (missingT.length) pen.saveTypes(missingT);
    back(res, url, missingC.length + missingT.length ? `Added ${missingC.length + missingT.length} standard penalty type(s)` : 'Nothing missing: every standard penalty type is already in the list');
  });
});

// ---------------------------------------------------------------------------
// Standings: points and tiebreakers
// ---------------------------------------------------------------------------
router.get('/rules/standings', adminOnly, (req, res) => {
  const season = currentSeason();
  const sd = season ? st.standings(season.id) : null;
  const keys = st.tiebreakerKeys();
  const tbs = keys.map(k => st.TIEBREAKERS.find(t => t.key === k));
  // For each team: what put it ahead of the team below it (when it wasn't the first criterion)
  const groups = !sd ? [] : (sd.byDivision.length > 1 ? sd.byDivision : [{ name: 'League', rows: sd.rows }]).map(g => ({
    name: g.name,
    rows: g.rows.map((r, i) => {
      const nx = g.rows[i + 1];
      let ahead = '';
      if (nx) {
        const ids = new Set([r.team.id, nx.team.id]);
        const at = tbs.findIndex(tb => tb.val(r, ids, sd.h2h) !== tb.val(nx, ids, sd.h2h));
        ahead = at === -1 ? 'Name (still tied)' : at > 0 ? tbs[at].label : '';
      }
      return { r, ahead };
    }),
  }));
  // clinched and eliminated, as they are now (shown here even while the public site hides them)
  const race = season ? clinch.status(season.id) : null;
  res.render('admin/rules-standings', { title: 'Standings & Tiebreakers', keys, all: st.TIEBREAKERS, tbs, groups, pseason: season, race });
});

router.post('/rules/standings', adminOnly, (req, res) => {
  const url = '/admin/rules/standings';
  const b = req.body;
  const pts = k => String(Math.max(0, Math.min(10, Math.floor(Number(b[k]) || 0))));
  const valid = new Set(st.TIEBREAKERS.map(t => t.key));
  const keys = [];
  for (let i = 1; i <= st.TIEBREAKERS.length; i++) {
    const k = str(b[`tb${i}`]);
    if (valid.has(k) && !keys.includes(k)) keys.push(k);
  }
  if (!keys.length) return back(res, url, 'Choose at least one way to rank the teams', true);
  const season = currentSeason(), gpt = str(b.games_per_team);
  if (gpt && !/^\d{1,3}$/.test(gpt)) return back(res, url, 'Games per team: a whole number, or leave it empty', true);
  setSettings({ points_win: pts('points_win'), points_otl: pts('points_otl'), points_sol: pts('points_sol'), points_tie: pts('points_tie'), tiebreakers: keys.join(','), clinch_marks: b.clinch_marks ? '1' : '0' });
  if (season && 'games_per_team' in b) update('seasons', season.id, { games_per_team: Number(gpt) > 0 ? Number(gpt) : null });
  back(res, url, 'Standings rules saved. Standings, playoff seeding and the draft order now use them.');
});

module.exports = router;
