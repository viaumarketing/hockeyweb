'use strict';
// Admin: trades. Teams propose, every team in the trade accepts, the league approves.
const express = require('express');
const { requireRole } = require('../lib/auth');
const trades = require('../lib/trades');
const st = require('../lib/stats');
const { forbid, back, str, attempt } = require('./admin-util');

const router = express.Router();
const notScorekeeper = requireRole('admin', 'team');

function canSee(user, t) {
  return user.role === 'admin' || t.teams.some(x => x.team_id === user.team_id);
}

router.get('/trades', notScorekeeper, (req, res) => {
  const teamId = req.user.role === 'team' ? req.user.team_id : Number(req.query.team) || null;
  const all = trades.listTrades({ teamId });
  const mine = new Set(trades.needsAction(req.user).map(t => t.id));
  res.render('admin/trades', {
    title: 'Trades', teamId,
    action: all.filter(t => mine.has(t.id)),
    open: all.filter(t => ['pending', 'league'].includes(t.status) && !mine.has(t.id)),
    done: all.filter(t => !['pending', 'league'].includes(t.status)).slice(0, 60),
    teams: st.teamsMap().rows.filter(t => t.active),
  });
});

router.get('/trades/new', notScorekeeper, (req, res) => {
  const all = st.teamsMap().rows.filter(t => t.active);
  const picked = req.query.t == null ? [] : [].concat(req.query.t);
  let ids = [...String(req.query.teams || '').split(','), ...picked].map(Number).filter(id => all.some(t => t.id === id));
  if (req.user.role === 'team' && ids.length && !ids.includes(req.user.team_id)) ids.unshift(req.user.team_id);
  ids = [...new Set(ids)].slice(0, 3);
  const chosen = ids.length >= 2 ? ids.map(id => ({ team: st.teamsMap().map.get(id), ...trades.assets(id) })) : null;
  res.render('admin/trade-new', { title: 'Propose a Trade', teams: all, ids, chosen });
});

// Form fields: item = "kind:id:fromTeam" (checked assets), to:<kind>:<id> = destination for 3-team trades,
// other_<fromTeam> = free-text item, other_to_<fromTeam> = its destination.
function parseItems(b, ids) {
  const items = [];
  const raw = b.item == null ? [] : Array.isArray(b.item) ? b.item : [b.item];
  const dest = (from, key) => {
    if (ids.length === 2) return ids.find(id => id !== from);
    return Number(b[key]) || null;
  };
  for (const v of raw) {
    const [kind, id, from] = String(v).split(':');
    const f = Number(from);
    const it = { kind, from_team_id: f, to_team_id: dest(f, `to:${kind}:${id}`) };
    if (kind === 'player') it.player_id = Number(id);
    else if (kind === 'pick') it.pick_id = Number(id);
    else if (kind === 'list') it.entry_id = Number(id);
    else continue;
    items.push(it);
  }
  for (const from of ids) {
    const text = str(b[`other_${from}`]);
    if (text) items.push({ kind: 'other', from_team_id: from, to_team_id: dest(from, `other_to_${from}`), description: text });
  }
  return items;
}

router.post('/trades', notScorekeeper, (req, res) => {
  const ids = String(req.body.teams || '').split(',').map(Number).filter(Boolean);
  const url = `/admin/trades/new?teams=${ids.join(',')}`;
  attempt(res, url, () => {
    const id = trades.propose({ team_ids: ids, items: parseItems(req.body, ids), notes: req.body.notes }, req.user);
    back(res, `/admin/trades/${id}`, req.user.role === 'team' ? 'Trade proposed. The other team(s) have been asked to accept it.' : 'Trade entered. Record each team’s answer below.');
  });
});

router.get('/trades/:id', notScorekeeper, (req, res) => {
  const t = trades.getTrade(req.params.id);
  if (!canSee(req.user, t)) throw forbid();
  res.render('admin/trade', { title: `Trade #${t.id}`, t, STATUS: trades.STATUS });
});

router.post('/trades/:id', notScorekeeper, (req, res) => {
  const t = trades.getTrade(req.params.id);
  if (!canSee(req.user, t)) throw forbid();
  const url = `/admin/trades/${t.id}`;
  const a = str(req.body.action);
  attempt(res, url, () => {
    if (a === 'accept' || a === 'reject') {
      const teamId = req.user.role === 'admin' ? Number(req.body.team_id) : req.user.team_id;
      const r = trades.respond(t.id, teamId, a === 'accept', req.user);
      return back(res, url, a === 'reject' ? 'Trade rejected' : r.status === 'league' ? 'Accepted. Every team has accepted, so the trade now goes to the league for approval.' : 'Accepted. Waiting for the other team(s).');
    }
    if (a === 'approve' || a === 'deny') {
      trades.decide(t.id, a === 'approve', req.body.league_note, req.user);
      return back(res, url, a === 'approve' ? 'Trade approved. Rosters, picks and lists have been updated.' : 'Trade not approved');
    }
    if (a === 'cancel') {
      trades.cancel(t.id, req.user);
      return back(res, url, 'Trade withdrawn');
    }
    back(res, url, 'Nothing to do', true);
  });
});

module.exports = router;
