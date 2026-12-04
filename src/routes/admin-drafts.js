'use strict';
// Admin: drafts. The league sets up the draft and runs it; teams make their picks from the draft room.
const express = require('express');
const { all, get } = require('../db');
const { requireRole } = require('../lib/auth');
const draft = require('../lib/draft');
const lists = require('../lib/lists');
const st = require('../lib/stats');
const csv = require('../lib/csv');
const { currentSeason, allSeasons } = require('../lib/settings');
const { forbid, back, str, csvUpload, attempt } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');
const notScorekeeper = requireRole('admin', 'team');

router.get('/drafts', notScorekeeper, (req, res) => {
  res.render('admin/drafts', { title: 'Draft', drafts: draft.allDrafts(), STATUS: draft.STATUS, lists: lists.allLists(), allSeasons: allSeasons() });
});

router.post('/drafts', adminOnly, (req, res) => {
  attempt(res, '/admin/drafts', () => {
    const id = draft.create(req.body);
    back(res, `/admin/drafts/${id}`, 'Draft created. The order is set to reverse standings; adjust it below, then add your prospects.');
  });
});

router.get('/drafts/:id', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const b = draft.board(d.id);
  const q = str(req.query.q).replace(/[%_]/g, '');
  const found = q.length >= 2 ? all(`SELECT p.* FROM players p WHERE (p.first_name || ' ' || p.last_name) LIKE ? OR p.last_name LIKE ? ORDER BY p.last_name LIMIT 30`, `%${q}%`, `${q}%`) : [];
  const teamsNotInOrder = st.teamsMap().rows.filter(t => t.active && !b.order.some(o => o.team_id === t.id));
  res.render('admin/draft', {
    title: d.name, d, b, prospects: draft.prospects(d.id), found, q, teamsNotInOrder, STATUS: draft.STATUS,
    lists: lists.allLists(), allSeasons: allSeasons(), teams: st.teamsMap().rows.filter(t => t.active),
  });
});

router.post('/drafts/:id/settings', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  if (req.body.action === 'delete') {
    if (d.status === 'live') return back(res, `/admin/drafts/${d.id}`, 'Pause or finish the draft before deleting it', true);
    if (get('SELECT 1 FROM trade_items i JOIN draft_picks k ON k.id = i.pick_id JOIN trades t ON t.id = i.trade_id WHERE k.draft_id = ? AND t.status = ?', d.id, 'approved')) {
      return back(res, `/admin/drafts/${d.id}`, 'Picks from this draft were traded. Mark it complete instead of deleting it.', true);
    }
    require('../db').run('DELETE FROM drafts WHERE id = ?', d.id);
    return back(res, '/admin/drafts', `${d.name} deleted`);
  }
  draft.updateDraft(d.id, req.body);
  back(res, `/admin/drafts/${d.id}`, 'Draft settings saved');
});

router.post('/drafts/:id/order', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const url = `/admin/drafts/${d.id}#order`;
  attempt(res, url, () => {
    let ids;
    if (req.body.action === 'standings') ids = draft.defaultOrder(d.season_id);
    else if (req.body.action === 'random') ids = draft.order(d.id).map(o => o.team_id).sort(() => Math.random() - 0.5);
    else {
      // pos_<teamId> = position; blank removes the team from the draft
      ids = Object.entries(req.body).filter(([k, v]) => k.startsWith('pos_') && str(v) !== '')
        .map(([k, v]) => ({ id: Number(k.slice(4)), pos: Number(v) })).sort((a, b) => a.pos - b.pos).map(x => x.id);
      if (Number(req.body.add_team)) ids.push(Number(req.body.add_team));
    }
    draft.setOrder(d.id, ids);
    back(res, url, 'Draft order saved');
  });
});

router.post('/drafts/:id/generate', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  attempt(res, `/admin/drafts/${d.id}#picks`, () => {
    draft.generate(d.id);
    back(res, `/admin/drafts/${d.id}#picks`, 'Picks created');
  });
});

router.post('/drafts/:id/prospects', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const url = `/admin/drafts/${d.id}${req.body.q ? `?q=${encodeURIComponent(req.body.q)}` : ''}#prospects`;
  attempt(res, url, () => {
    draft.addProspect(d.id, req.body);
    back(res, url, 'Prospect added');
  });
});

router.post('/drafts/:id/prospects/import', adminOnly, csvUpload.single('file'), (req, res) => {
  const d = draft.getDraft(req.params.id);
  const rows = csv.parseObjects(req.file ? req.file.buffer.toString('utf8') : str(req.body.csv));
  let n = 0;
  const skipped = [];
  for (const r of rows) {
    const first = r.first_name || r.first || (r.name || '').split(' ')[0];
    const last = r.last_name || r.last || (r.name || '').split(' ').slice(1).join(' ');
    if (!first || !last) continue;
    try {
      draft.addProspect(d.id, { ...r, first_name: first, last_name: last, birthdate: r.birthdate || r.dob, current_team: r.current_team || r.team, player_id: null });
      n++;
    } catch (e) {
      if (!e.status || e.status >= 500) throw e;
      skipped.push(`${first} ${last}`);
    }
  }
  back(res, `/admin/drafts/${d.id}#prospects`, `Imported ${n} prospect${n === 1 ? '' : 's'}${skipped.length ? `. Skipped ${skipped.length} already in the pool.` : ''}`, n === 0);
});

router.post('/draft-prospects/:pid/delete', adminOnly, (req, res) => {
  const p = get('SELECT * FROM draft_prospects WHERE id = ?', Number(req.params.pid));
  if (!p) return back(res, '/admin/drafts', 'Prospect not found', true);
  attempt(res, `/admin/drafts/${p.draft_id}#prospects`, () => {
    draft.removeProspect(p.id);
    back(res, `/admin/drafts/${p.draft_id}#prospects`, 'Prospect removed');
  });
});

router.post('/draft-picks/:pid/owner', adminOnly, (req, res) => {
  const k = get('SELECT * FROM draft_picks WHERE id = ?', Number(req.params.pid));
  if (!k) return back(res, '/admin/drafts', 'Pick not found', true);
  attempt(res, `/admin/drafts/${k.draft_id}#picks`, () => {
    draft.reassign(k.id, req.body.team_id);
    back(res, `/admin/drafts/${k.draft_id}#picks`, `Pick ${k.overall} reassigned`);
  });
});

// ---------------------------------------------------------------------------
// Draft room (admin and teams)
// ---------------------------------------------------------------------------
function roomData(req, d) {
  const b = draft.board(d.id);
  const myTeamId = req.user.role === 'team' ? req.user.team_id : null;
  const onClockTeam = b.onClock ? b.onClock.team_id : null;
  return {
    b, myTeamId, myTurn: d.status === 'live' && !!myTeamId && onClockTeam === myTeamId,
    myPicks: myTeamId ? b.picks.filter(k => k.team_id === myTeamId) : [],
  };
}

router.get('/drafts/:id/room', notScorekeeper, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const data = roomData(req, d);
  if (req.query.fragment === 'board') return res.render('public/_draftboard', { ...data, view: req.query.view === 'team' ? 'team' : 'round', room: true });
  const q = str(req.query.q).replace(/[%_]/g, '');
  const season = currentSeason();
  const found = q.length >= 2 ? all(`SELECT p.*, r.team_id FROM players p LEFT JOIN roster r ON r.player_id = p.id AND r.season_id = ? AND r.status NOT IN ('released', 'traded')
    WHERE (p.first_name || ' ' || p.last_name) LIKE ? OR p.last_name LIKE ? GROUP BY p.id ORDER BY p.last_name LIMIT 30`, season ? season.id : 0, `%${q}%`, `${q}%`)
    .map(p => ({ ...p, team: p.team_id ? st.teamsMap().map.get(p.team_id) : null })) : [];
  res.render('admin/draft-room', { title: `${d.name}: Draft Room`, d, ...data, prospects: draft.prospects(d.id), found, q, STATUS: draft.STATUS, view: req.query.view === 'team' ? 'team' : 'round' });
});

router.post('/drafts/:id/pick', notScorekeeper, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const url = `/admin/drafts/${d.id}/room`;
  const json = (req.headers.accept || '').includes('application/json');
  try {
    draft.makePick(d.id, req.body, req.user);
    if (json) return res.json({ ok: true });
    back(res, url, 'Pick is in!');
  } catch (e) {
    if (!e.status || e.status >= 500) throw e;
    if (json) return res.status(e.status).json({ error: e.message });
    back(res, url, e.message, true);
  }
});

router.post('/drafts/:id/control', adminOnly, (req, res) => {
  const d = draft.getDraft(req.params.id);
  const url = req.body.back === 'setup' ? `/admin/drafts/${d.id}` : `/admin/drafts/${d.id}/room`;
  attempt(res, url, () => {
    const a = str(req.body.action);
    const msgs = { start: 'The draft is live', pause: 'Draft paused', skip: 'Pick skipped', undo: 'Last pick undone', finish: 'Draft marked complete', clock: 'Clock restarted' };
    if (a === 'start') draft.start(d.id);
    else if (a === 'pause') draft.pause(d.id);
    else if (a === 'skip') draft.skip(d.id, req.user);
    else if (a === 'undo') draft.undo(d.id);
    else if (a === 'finish') draft.finish(d.id);
    else if (a === 'clock') {
      const fresh = draft.getDraft(d.id);
      require('../db').update('drafts', d.id, fresh.status === 'live' ? { clock_started_at: Date.now() } : { paused_remaining: null });
      draft.publish(d.id);
    } else throw forbid();
    back(res, url, msgs[a]);
  });
});

module.exports = router;
