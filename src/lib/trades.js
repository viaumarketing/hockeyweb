'use strict';
// Trades: a team (or the league) proposes a trade between two or three teams. Every team
// in it must accept, then the league approves it. On approval the players, draft picks and
// list rights move automatically, and the trade appears on the public transactions page.

const { all, get, run, tx, insert, update } = require('../db');
const { currentSeason } = require('./settings');
const { teamsMap } = require('./stats');
const lists = require('./lists');
const alerts = () => require('./notify');   // staff alerts: a trade to answer, to approve, decided

const STATUS = {
  pending: 'Waiting for teams',
  league: 'Waiting for league approval',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};

function badReq(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const clean = v => (v == null ? '' : String(v).trim());
const nowISO = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const team = id => teamsMap().map.get(id) || { id, abbr: '?', city: '', name: 'Unknown team' };

// ---------------------------------------------------------------------------
// What a team can trade
// ---------------------------------------------------------------------------
function rosterPlayers(teamId, seasonId) {
  return all(`SELECT p.id, p.first_name, p.last_name, p.position, r.number, r.status, r.letter FROM roster r JOIN players p ON p.id = r.player_id
    WHERE r.team_id = ? AND r.season_id = ? AND r.status NOT IN ('released', 'traded') ORDER BY p.last_name, p.first_name`, teamId, seasonId || 0);
}
function ownedPicks(teamId) {
  return all(`SELECT k.*, d.name AS draft_name, d.status AS draft_status FROM draft_picks k JOIN drafts d ON d.id = k.draft_id
    WHERE k.team_id = ? AND k.player_name IS NULL AND k.skipped = 0 AND d.status != 'complete' ORDER BY d.id, k.overall`, teamId);
}
function ownedEntries(teamId) {
  // a player on waivers can't be traded: they're claimed or released when the waivers end
  return lists.allLists().flatMap(l => lists.entries(l.id, teamId).filter(e => !e.waiver).map(e => ({ ...e, list_name: l.name })));
}
function assets(teamId) {
  const season = currentSeason();
  return { players: rosterPlayers(teamId, season && season.id), picks: ownedPicks(teamId), entries: ownedEntries(teamId) };
}

function pickLabel(k) {
  const via = k.original_team_id !== k.team_id ? ` (${team(k.original_team_id).abbr})` : '';
  return `${k.draft_name}: round ${k.round}, pick ${k.overall} overall${via}`;
}
function playerLabel(p) {
  return `${p.position || ''} ${p.first_name} ${p.last_name}`.trim();
}

// Validate one item against what the from-team owns right now; returns a description.
function check(item, seasonId) {
  const from = Number(item.from_team_id);
  if (item.kind === 'player') {
    const p = get(`SELECT p.*, r.id AS roster_id FROM roster r JOIN players p ON p.id = r.player_id
      WHERE r.player_id = ? AND r.team_id = ? AND r.season_id = ? AND r.status NOT IN ('released', 'traded')`, Number(item.player_id), from, seasonId || 0);
    if (!p) throw badReq(`${team(from).abbr} no longer has that player on its roster`, 409);
    return playerLabel(p);
  }
  if (item.kind === 'pick') {
    const k = get(`SELECT k.*, d.name AS draft_name, d.status AS draft_status FROM draft_picks k JOIN drafts d ON d.id = k.draft_id WHERE k.id = ?`, Number(item.pick_id));
    if (!k || k.team_id !== from) throw badReq(`${team(from).abbr} no longer owns that draft pick`, 409);
    if (k.player_name || k.skipped || k.draft_status === 'complete') throw badReq(`That draft pick (${pickLabel(k)}) has already been used`, 409);
    return pickLabel(k);
  }
  if (item.kind === 'list') {
    const e = get('SELECT id, team_id, list_id FROM list_entries WHERE id = ?', Number(item.entry_id));
    if (!e || e.team_id !== from) throw badReq(`${team(from).abbr} no longer holds those list rights`, 409);
    const full = lists.getEntry(e.id);
    if (full.waiver) throw badReq(`${full.name} is on waivers, so those rights can't be traded`, 409);
    return `Rights to ${full.name} (${lists.getList(e.list_id).name})`;
  }
  if (item.kind === 'other') {
    const d = clean(item.description);
    if (!d) throw badReq('Describe the other item (for example, future considerations)');
    return d.slice(0, 300);
  }
  throw badReq('Unknown trade item');
}

// ---------------------------------------------------------------------------
// Propose, respond, approve
// ---------------------------------------------------------------------------
// data: { team_ids: [..], items: [{ kind, from_team_id, to_team_id, player_id|pick_id|entry_id|description }], notes }
function propose(data, user) {
  const teamIds = [...new Set((data.team_ids || []).map(Number).filter(Boolean))];
  if (teamIds.length < 2 || teamIds.length > 3) throw badReq('A trade needs two or three teams');
  for (const id of teamIds) if (!get('SELECT id FROM teams WHERE id = ?', id)) throw badReq('Unknown team');
  if (user.role === 'team' && !teamIds.includes(user.team_id)) throw badReq('Your team must be part of the trade', 403);
  if (user.role !== 'team' && user.role !== 'admin') throw badReq('Only teams and the league can propose trades', 403);
  const items = (data.items || []).filter(i => i && i.kind);
  if (!items.length) throw badReq('Add at least one player, pick or other item to the trade');
  const season = currentSeason();
  const seen = new Set();
  const rows = items.map(i => {
    const from = Number(i.from_team_id), to = Number(i.to_team_id);
    if (!teamIds.includes(from) || !teamIds.includes(to) || from === to) throw badReq('Each item must go from one team in the trade to another');
    const key = `${i.kind}:${i.player_id || i.pick_id || i.entry_id || i.description}`;
    if (i.kind !== 'other' && seen.has(key)) throw badReq('The same item is in the trade twice');
    seen.add(key);
    return {
      kind: i.kind, from_team_id: from, to_team_id: to, description: check(i, season && season.id),
      player_id: i.kind === 'player' ? Number(i.player_id) : null,
      pick_id: i.kind === 'pick' ? Number(i.pick_id) : null,
      entry_id: i.kind === 'list' ? Number(i.entry_id) : null,
    };
  });
  for (const id of teamIds) {
    if (!rows.some(r => r.from_team_id === id || r.to_team_id === id)) throw badReq(`${team(id).city} ${team(id).name} gives and receives nothing in this trade`);
  }
  const tradeId = tx(() => {
    const id = insert('trades', {
      status: 'pending', season_id: season ? season.id : null, created_by: user.id,
      proposed_by_team_id: user.role === 'team' ? user.team_id : null, notes: clean(data.notes) || null,
    });
    for (const t of teamIds) {
      const mine = user.role === 'team' && user.team_id === t;
      insert('trade_teams', { trade_id: id, team_id: t, status: mine ? 'accepted' : 'pending', decided_by: mine ? user.id : null, decided_at: mine ? nowISO() : null });
    }
    for (const r of rows) insert('trade_items', { trade_id: id, ...r });
    return id;
  });
  alerts().trade('proposed', tradeId, user);   // the teams asked to answer are told
  return tradeId;
}

function getTrade(id) {
  const t = get(`SELECT t.*, u.name AS created_by_name, d.name AS decided_by_name FROM trades t
    LEFT JOIN users u ON u.id = t.created_by LEFT JOIN users d ON d.id = t.decided_by WHERE t.id = ?`, Number(id));
  if (!t) throw badReq('Trade not found', 404);
  return decorate(t);
}
function decorate(t) {
  const teams = all(`SELECT tt.*, u.name AS decided_by_name FROM trade_teams tt LEFT JOIN users u ON u.id = tt.decided_by WHERE tt.trade_id = ? ORDER BY tt.rowid`, t.id)
    .map(x => ({ ...x, team: team(x.team_id) }));
  const items = all('SELECT * FROM trade_items WHERE trade_id = ? ORDER BY id', t.id)
    .map(i => ({ ...i, from: team(i.from_team_id), to: team(i.to_team_id) }));
  // what each team receives
  const sides = teams.map(x => ({ team: x.team, status: x.status, decided_at: x.decided_at, decided_by_name: x.decided_by_name, gets: items.filter(i => i.to_team_id === x.team_id) }));
  return { ...t, teams, items, sides, statusText: STATUS[t.status] || t.status, proposer: t.proposed_by_team_id ? team(t.proposed_by_team_id) : null };
}

function listTrades({ teamId, status, limit = 200 } = {}) {
  const where = [];
  const p = [];
  if (teamId) { where.push('EXISTS (SELECT 1 FROM trade_teams tt WHERE tt.trade_id = t.id AND tt.team_id = ?)'); p.push(teamId); }
  if (status) { where.push(`t.status IN (${status.map(() => '?').join(',')})`); p.push(...status); }
  return all(`SELECT t.*, u.name AS created_by_name, d.name AS decided_by_name FROM trades t LEFT JOIN users u ON u.id = t.created_by LEFT JOIN users d ON d.id = t.decided_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(t.decided_at, t.created_at) DESC, t.id DESC LIMIT ?`, ...p, limit).map(decorate);
}

// A team accepts or rejects (the league office can record a team's answer for it).
function respond(tradeId, teamId, accept, user) {
  const t = getTrade(tradeId);
  teamId = Number(teamId);
  if (t.status !== 'pending') throw badReq('This trade is no longer waiting for the teams', 409);
  const tt = t.teams.find(x => x.team_id === teamId);
  if (!tt) throw badReq('That team is not part of this trade');
  if (tt.status !== 'pending') throw badReq(`The ${team(teamId).name} have already ${tt.status} this trade`, 409);
  if (!(user.role === 'admin' || (user.role === 'team' && user.team_id === teamId))) throw badReq('You cannot answer for that team', 403);
  tx(() => {
    run('UPDATE trade_teams SET status = ?, decided_by = ?, decided_at = ? WHERE trade_id = ? AND team_id = ?', accept ? 'accepted' : 'rejected', user.id, nowISO(), t.id, teamId);
    if (!accept) {
      update('trades', t.id, { status: 'rejected', decided_at: nowISO(), league_note: `Rejected by the ${team(teamId).city} ${team(teamId).name}` });
    } else if (!get("SELECT 1 FROM trade_teams WHERE trade_id = ? AND status != 'accepted'", t.id)) {
      update('trades', t.id, { status: 'league' });
    }
  });
  // a team said no (the others are told), or the last team said yes (the league is)
  alerts().trade(accept ? 'league' : 'rejected', t.id, user);
  return getTrade(t.id);
}

function cancel(tradeId, user) {
  const t = getTrade(tradeId);
  if (!['pending', 'league'].includes(t.status)) throw badReq('This trade can no longer be cancelled', 409);
  const mine = user.role === 'admin' || (user.role === 'team' && t.proposed_by_team_id === user.team_id);
  if (!mine) throw badReq('Only the team that proposed the trade can withdraw it', 403);
  update('trades', t.id, { status: 'cancelled', decided_at: nowISO(), decided_by: user.id });
}

// League decision. Approving makes every move; nothing moves if any item is no longer valid.
function decide(tradeId, approve, note, user) {
  if (!user || user.role !== 'admin') throw badReq('Only the league can approve trades', 403);
  const t = getTrade(tradeId);
  if (!approve) {
    if (!['pending', 'league'].includes(t.status)) throw badReq('This trade has already been decided', 409);
    update('trades', t.id, { status: 'rejected', league_note: clean(note) || 'Not approved by the league', decided_by: user.id, decided_at: nowISO() });
    alerts().trade('decided', t.id, user);
    return getTrade(t.id);
  }
  if (t.status !== 'league') throw badReq('Every team must accept the trade before the league approves it', 409);
  const season = currentSeason();
  tx(() => {
    for (const i of t.items) check(i, season && season.id);
    for (const i of t.items) execute(i, season);
    update('trades', t.id, { status: 'approved', league_note: clean(note) || null, decided_by: user.id, decided_at: nowISO(), season_id: season ? season.id : t.season_id });
  });
  alerts().trade('decided', t.id, user);
  return getTrade(t.id);
}

function execute(i, season) {
  if (i.kind === 'player') {
    const old = get("SELECT * FROM roster WHERE player_id = ? AND team_id = ? AND season_id = ? AND status NOT IN ('released', 'traded')", i.player_id, i.from_team_id, season.id);
    run("UPDATE roster SET status = 'traded', letter = NULL WHERE id = ?", old.id);
    const taken = old.number && get("SELECT 1 FROM roster WHERE season_id = ? AND team_id = ? AND number = ? AND status NOT IN ('released', 'traded') AND player_id != ?", season.id, i.to_team_id, old.number, i.player_id);
    run(`INSERT INTO roster (season_id, team_id, player_id, number, status) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(season_id, team_id, player_id) DO UPDATE SET status = excluded.status, number = COALESCE(excluded.number, roster.number)`,
    season.id, i.to_team_id, i.player_id, taken ? null : old.number, old.status === 'AP' ? 'AP' : 'active');
    // the player's list rights held by the old team go with him
    // (not rights on waivers: those are claimed or released when the waivers end)
    for (const e of all(`SELECT id FROM list_entries e WHERE player_id = ? AND team_id = ?
      AND NOT EXISTS (SELECT 1 FROM waivers w WHERE w.entry_id = e.id AND w.status IN ('on', 'decide'))`, i.player_id, i.from_team_id)) lists.moveEntry(e.id, i.to_team_id);
    // so does the rest of any suspension he is serving
    require('./suspensions').followTrade(i.player_id, i.to_team_id);
  } else if (i.kind === 'pick') {
    run('UPDATE draft_picks SET team_id = ? WHERE id = ?', i.to_team_id, i.pick_id);
  } else if (i.kind === 'list') {
    lists.moveEntry(i.entry_id, i.to_team_id);
  }
}

// Trades waiting on this user
function needsAction(user) {
  if (!user) return [];
  if (user.role === 'admin') return listTrades({ status: ['league'] });
  if (user.role === 'team') {
    return listTrades({ teamId: user.team_id, status: ['pending'] }).filter(t => t.teams.some(x => x.team_id === user.team_id && x.status === 'pending'));
  }
  return [];
}

module.exports = { STATUS, assets, propose, getTrade, listTrades, respond, cancel, decide, needsAction, pickLabel };
