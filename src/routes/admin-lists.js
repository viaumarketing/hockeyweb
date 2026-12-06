'use strict';
// Admin: player lists (protected, affiliate, custom). The league creates the lists;
// each team manages its own entries (players in the system or external players).
const express = require('express');
const { all, get, run, tx } = require('../db');
const { requireRole, canManageTeam } = require('../lib/auth');
const { currentSeason } = require('../lib/settings');
const lists = require('../lib/lists');
const waivers = require('../lib/waivers');
const st = require('../lib/stats');
const csv = require('../lib/csv');
const { forbid, back, str, csvUpload, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
const notScorekeeper = requireRole('admin', 'team');

router.get('/lists', notScorekeeper, (req, res) => {
  const ls = lists.allLists().map(l => {
    const c = lists.counts(l.id);
    return { ...l, total: [...c.values()].reduce((a, b) => a + b, 0), mine: req.user.team_id ? c.get(req.user.team_id) || 0 : null };
  });
  res.render('admin/lists', { title: 'Player Lists', ls, KINDS: lists.KINDS });
});

router.post('/lists', adminOnly, (req, res) => {
  attempt(res, '/admin/lists', () => {
    const id = lists.createList(req.body);
    back(res, `/admin/lists/${id}`, 'List created');
  });
});

router.post('/lists/:id/settings', adminOnly, (req, res) => {
  const l = lists.getList(req.params.id);
  if (req.body.action === 'delete') {
    run('DELETE FROM player_lists WHERE id = ?', l.id);
    return back(res, '/admin/lists', `${l.name} deleted`);
  }
  lists.updateList(l.id, req.body);
  back(res, `/admin/lists/${l.id}`, 'List settings saved');
});

function searchPlayers(q, seasonId) {
  q = str(q).replace(/[%_]/g, '');
  if (q.length < 2) return [];
  return all(`SELECT p.*, r.team_id, r.number, r.status FROM players p
      LEFT JOIN roster r ON r.player_id = p.id AND r.season_id = ? AND r.status NOT IN ('released', 'traded')
    WHERE (p.first_name || ' ' || p.last_name) LIKE ? OR p.last_name LIKE ? OR p.hometown LIKE ?
    GROUP BY p.id ORDER BY p.last_name, p.first_name LIMIT 40`, seasonId || 0, `%${q}%`, `${q}%`, `%${q}%`)
    .map(p => ({ ...p, team: p.team_id ? st.teamsMap().map.get(p.team_id) : null }));
}

router.get('/lists/:id', notScorekeeper, (req, res) => {
  const list = lists.getList(req.params.id);
  const isAdmin = req.user.role === 'admin';
  const teamId = isAdmin ? Number(req.query.team) || null : req.user.team_id;
  const entries = lists.entries(list.id, teamId);
  const season = currentSeason();
  const found = searchPlayers(req.query.q, season && season.id);
  // where each found player already appears on this list
  const onList = new Map(), waived = new Map();
  for (const e of all('SELECT player_id, team_id FROM list_entries WHERE list_id = ? AND player_id IS NOT NULL', list.id)) onList.set(e.player_id, e.team_id);
  for (const e of all(`SELECT e.player_id, w.id FROM list_entries e JOIN waivers w ON w.entry_id = e.id AND w.status IN ('on', 'decide')
    WHERE e.list_id = ? AND e.player_id IS NOT NULL`, list.id)) waived.set(e.player_id, e.id);
  const c = lists.counts(list.id);
  const teams = st.teamsMap().rows.filter(t => t.active);
  // releasing a player from a protected list: who goes on waivers, and until when
  waivers.process();
  const rule = list.kind === 'protected' ? waivers.rule() : null;
  const closes = rule && rule.on ? waivers.when(waivers.closesAt().ms) : null;
  res.render('admin/list', {
    title: list.name, list, entries, found, onList, waived, teamId, teams, counts: c, KINDS: lists.KINDS, q: str(req.query.q),
    waiverRule: rule && rule.on ? waivers.describe(rule) : null, closes, needsWaivers: e => (closes ? waivers.needs(e, list) : { applies: false }),
    waiverWhen: ms => waivers.when(ms),
    canEdit: lists.canEdit(req.user, list, teamId || req.user.team_id),
    canCallUp: e => season && canManageTeam(req.user, e.team_id),
    team: teamId ? st.teamsMap().map.get(teamId) : null,
    teamOf: id => st.teamsMap().map.get(id) || { abbr: '?', city: '', name: '' },
  });
});

function listUrl(list, teamId, user) {
  return `/admin/lists/${list.id}${user.role === 'admin' && teamId ? `?team=${teamId}` : ''}`;
}

router.post('/lists/:id/entries', notScorekeeper, (req, res) => {
  const list = lists.getList(req.params.id);
  const teamId = req.user.role === 'admin' ? Number(req.body.team_id) : req.user.team_id;
  let url = listUrl(list, teamId, req.user);
  // back to the same search results, to add the next player
  const q = String(req.body.q || '').trim().slice(0, 60);
  if (q) url += `${url.includes('?') ? '&' : '?'}q=${encodeURIComponent(q)}`;
  attempt(res, url, () => {
    if (!teamId) throw Object.assign(new Error('Choose the team this player goes on'), { status: 400 });
    const force = req.user.role === 'admin' && !!req.body.force;
    lists.addEntry(list.id, teamId, req.body, req.user, { force });
    back(res, url, 'Player added to the list');
  });
});

router.post('/lists/:id/import', notScorekeeper, csvUpload.single('file'), (req, res) => {
  const list = lists.getList(req.params.id);
  const teamId = req.user.role === 'admin' ? Number(req.body.team_id) : req.user.team_id;
  const url = listUrl(list, teamId, req.user);
  if (!teamId) return back(res, url, 'Choose the team for the imported players', true);
  if (!lists.canEdit(req.user, list, teamId)) throw forbid();
  const rows = csv.parseObjects(req.file ? req.file.buffer.toString('utf8') : str(req.body.csv));
  let added = 0;
  const problems = [];
  for (const r of rows) {
    const first = r.first_name || r.first || (r.name || '').split(' ')[0];
    const last = r.last_name || r.last || (r.name || '').split(' ').slice(1).join(' ');
    if (!first || !last) continue;
    // match a player already in the system when the name (and birthdate, if given) agree
    const dob = r.birthdate || r.dob || '';
    const sys = get(`SELECT id FROM players WHERE lower(first_name) = lower(?) AND lower(last_name) = lower(?) ${dob ? 'AND (birthdate IS NULL OR birthdate = ?)' : ''} LIMIT 1`,
      ...(dob ? [first, last, dob] : [first, last]));
    try {
      lists.addEntry(list.id, teamId, sys ? { player_id: sys.id, notes: r.notes, current_team: r.current_team || r.team }
        : { first_name: first, last_name: last, position: r.position || r.pos, birthdate: dob, hometown: r.hometown, current_team: r.current_team || r.team, notes: r.notes }, req.user);
      added++;
    } catch (e) {
      if (!e.status || e.status >= 500) throw e;
      problems.push(`${first} ${last}: ${e.message}`);
    }
  }
  const msg = `Added ${added} player${added === 1 ? '' : 's'}` + (problems.length ? `. Skipped ${problems.length}: ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? '…' : ''}` : '');
  back(res, url, msg, added === 0);
});

router.post('/list-entries/:id', notScorekeeper, (req, res) => {
  const e = lists.getEntry(req.params.id);
  const list = lists.getList(e.list_id);
  const url = listUrl(list, e.team_id, req.user);
  const action = req.body.action;
  attempt(res, url, () => {
    if (action === 'delete') {
      // from a protected list, a player who fits the waiver rule goes on waivers (the league may
      // release them at once anyway)
      const r = waivers.release(e.id, req.user, { skip: req.user.role === 'admin' && req.body.skip === '1' });
      if (r.waiverId) {
        const w = waivers.getWaiver(r.waiverId);
        return back(res, url, `${e.name} is on waivers. Other teams can claim the player until ${w.closes}; with no claim approved, ${e.name} is released then.`);
      }
      return back(res, url, list.kind === 'protected' ? `${e.name} is released from the list` : `${e.name} removed from the list`);
    }
    if (action === 'link') {
      if (req.user.role !== 'admin' && !lists.canEdit(req.user, list, e.team_id)) throw forbid();
      const pid = lists.linkEntry(e.id);
      return back(res, url, `${e.name} now has a player profile (#${pid})`);
    }
    if (action === 'callup') {
      if (!canManageTeam(req.user, e.team_id)) throw forbid();
      const season = currentSeason();
      if (!season) throw Object.assign(new Error('There is no current season'), { status: 400 });
      lists.callUp(e.id, season.id, req.body.number);
      return back(res, url, `${e.name} added to the ${season.name} roster as an affiliate player`);
    }
    if (action === 'move') {
      if (req.user.role !== 'admin') throw forbid();
      if (e.waiver) throw Object.assign(new Error(`${e.name} is on waivers: decide the claims, or cancel the waivers first`), { status: 409 });
      const to = Number(req.body.to_team);
      if (!get('SELECT id FROM teams WHERE id = ?', to)) throw Object.assign(new Error('Choose a team'), { status: 400 });
      tx(() => {
        const c = lists.conflict(list, to, e, e.id);
        if (c && c.team_id !== e.team_id && c.team_id !== to) throw Object.assign(new Error('That player is on another team\'s list'), { status: 409 });
        lists.moveEntry(e.id, to);
      });
      return back(res, url, `${e.name} moved`);
    }
    lists.updateEntry(e.id, req.body, req.user);
    back(res, url, 'Saved');
  });
});

module.exports = router;
