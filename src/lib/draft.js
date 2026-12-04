'use strict';
// Live draft: the league sets the order and the prospect pool, then runs the draft live.
// The team on the clock enters its pick from its draft room; everyone else (other teams,
// fans on the website) sees the board update instantly. Picks can be traded.

const { all, get, run, tx, insert, update } = require('../db');
const { teamsMap, standings } = require('./stats');
const { slugify } = require('./format');
const lists = require('./lists');
const live = require('./live');

const STATUS = { setup: 'Not started', live: 'Live', paused: 'Paused', complete: 'Complete' };
const POS = ['C', 'LW', 'RW', 'F', 'D', 'G'];

function badReq(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const clean = v => (v == null ? '' : String(v).trim());
const nul = v => clean(v) || null;
const nowISO = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const team = id => teamsMap().map.get(id) || null;

function getDraft(id) {
  const d = get('SELECT * FROM drafts WHERE id = ?', Number(id));
  if (!d) throw badReq('Draft not found', 404);
  return d;
}
const bySlug = slug => get('SELECT * FROM drafts WHERE slug = ?', String(slug)) || null;
function allDrafts() {
  return all(`SELECT d.*, (SELECT COUNT(*) FROM draft_picks k WHERE k.draft_id = d.id) AS picks,
      (SELECT COUNT(*) FROM draft_picks k WHERE k.draft_id = d.id AND (k.player_name IS NOT NULL OR k.skipped = 1)) AS made
    FROM drafts d ORDER BY CASE d.status WHEN 'live' THEN 0 WHEN 'paused' THEN 1 WHEN 'setup' THEN 2 ELSE 3 END, COALESCE(d.draft_date, d.created_at) DESC`);
}

function publish(draftId, extra) {
  live.publishTopic(`draft:${draftId}`, 'draft', { id: Number(draftId), at: Date.now(), ...(extra || {}) });
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
function fields(b) {
  const secs = Math.round(Number(b.pick_seconds));
  return {
    name: clean(b.name),
    season_id: Number(b.season_id) || null,
    draft_date: nul(b.draft_date),
    rounds: Math.max(1, Math.min(30, Math.round(Number(b.rounds)) || 5)),
    order_type: b.order_type === 'snake' ? 'snake' : 'straight',
    pick_seconds: secs >= 10 ? Math.min(secs, 3600) : null,
    list_id: Number(b.list_id) || null,
    public: b.public ? 1 : 0,
    description: nul(b.description),
  };
}

// Reverse order of the season's standings: the last-place team picks first.
function defaultOrder(seasonId) {
  const active = teamsMap().rows.filter(t => t.active);
  const rows = seasonId ? standings(seasonId).rows.map(r => r.team.id) : [];
  const ranked = rows.filter(id => active.some(t => t.id === id)).reverse();
  return [...ranked, ...active.map(t => t.id).filter(id => !ranked.includes(id))];
}

function create(b) {
  const f = fields(b);
  if (!f.name) throw badReq('Give the draft a name');
  let slug = slugify(f.name) || 'draft';
  if (bySlug(slug)) slug += '-' + Date.now().toString(36).slice(-4);
  return tx(() => {
    const id = insert('drafts', { ...f, slug, status: 'setup' });
    setOrder(id, defaultOrder(f.season_id));
    return id;
  });
}

function madeCount(draftId) {
  return get('SELECT COUNT(*) AS n FROM draft_picks WHERE draft_id = ? AND (player_name IS NOT NULL OR skipped = 1)', draftId).n;
}

function updateDraft(id, b) {
  const d = getDraft(id);
  const f = fields(b);
  if (!f.name) f.name = d.name;
  const reshape = f.rounds !== d.rounds || f.order_type !== d.order_type;
  if (reshape && madeCount(d.id)) { f.rounds = d.rounds; f.order_type = d.order_type; }
  tx(() => {
    update('drafts', d.id, f);
    if (reshape && !madeCount(d.id) && get('SELECT 1 FROM draft_picks WHERE draft_id = ?', d.id)) generate(d.id);
  });
  publish(d.id);
}

function order(draftId) {
  return all('SELECT * FROM draft_order WHERE draft_id = ? ORDER BY position', draftId).map(o => ({ ...o, team: team(o.team_id) })).filter(o => o.team);
}

function setOrder(draftId, teamIds) {
  const ids = [...new Set(teamIds.map(Number).filter(Boolean))];
  tx(() => {
    run('DELETE FROM draft_order WHERE draft_id = ?', draftId);
    ids.forEach((t, i) => insert('draft_order', { draft_id: draftId, team_id: t, position: i + 1 }));
    if (get('SELECT 1 FROM draft_picks WHERE draft_id = ?', draftId) && !madeCount(draftId)) generate(draftId);
  });
}

// Build (or rebuild) the pick list from the order. Ownership changes (traded picks) are kept.
function generate(draftId) {
  const d = getDraft(draftId);
  if (madeCount(d.id)) throw badReq('Picks have already been made in this draft', 409);
  const ord = order(d.id).map(o => o.team_id);
  if (ord.length < 2) throw badReq('Set the draft order first (at least two teams)');
  tx(() => {
    const old = new Map(all('SELECT * FROM draft_picks WHERE draft_id = ?', d.id).map(k => [`${k.round}:${k.original_team_id}`, k]));
    run('UPDATE draft_picks SET overall = -id WHERE draft_id = ?', d.id);
    let overall = 0;
    const keep = new Set();
    for (let r = 1; r <= d.rounds; r++) {
      const seq = d.order_type === 'snake' && r % 2 === 0 ? [...ord].reverse() : ord;
      seq.forEach((t, i) => {
        overall++;
        const prev = old.get(`${r}:${t}`);
        if (prev) {
          update('draft_picks', prev.id, { pick: i + 1, overall });
          keep.add(prev.id);
        } else {
          keep.add(insert('draft_picks', { draft_id: d.id, round: r, pick: i + 1, overall, team_id: t, original_team_id: t }));
        }
      });
    }
    for (const k of old.values()) if (!keep.has(k.id)) run('DELETE FROM draft_picks WHERE id = ?', k.id);
  });
  publish(d.id);
}

// ---------------------------------------------------------------------------
// Prospects
// ---------------------------------------------------------------------------
function prospectFields(b) {
  const pos = clean(b.position || b.pos).toUpperCase();
  const w = Number(b.weight);
  return {
    first_name: clean(b.first_name), last_name: clean(b.last_name),
    position: POS.includes(pos) ? pos : null,
    shoots: ['L', 'R'].includes(clean(b.shoots).toUpperCase()) ? clean(b.shoots).toUpperCase() : null,
    birthdate: /^\d{4}-\d{2}-\d{2}$/.test(clean(b.birthdate)) ? clean(b.birthdate) : null,
    hometown: nul(b.hometown), current_team: nul(b.current_team), height: nul(b.height),
    weight: w > 0 ? Math.round(w) : null, rank: Number(b.rank) > 0 ? Math.round(Number(b.rank)) : null, notes: nul(b.notes),
    player_id: Number(b.player_id) || null,
  };
}
function addProspect(draftId, b) {
  const d = getDraft(draftId);
  const f = prospectFields(b);
  if (f.player_id) {
    const p = get('SELECT * FROM players WHERE id = ?', f.player_id);
    if (!p) throw badReq('Player not found');
    Object.assign(f, { first_name: p.first_name, last_name: p.last_name, position: f.position || p.position, birthdate: f.birthdate || p.birthdate, hometown: f.hometown || p.hometown, shoots: f.shoots || p.shoots });
  }
  if (!f.first_name || !f.last_name) throw badReq('First and last name are required');
  const dup = get('SELECT id FROM draft_prospects WHERE draft_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?) AND COALESCE(birthdate, \'\') = COALESCE(?, \'\')', d.id, f.first_name, f.last_name, f.birthdate);
  if (dup) throw badReq(`${f.first_name} ${f.last_name} is already in the prospect pool`);
  const id = insert('draft_prospects', { ...f, draft_id: d.id });
  publish(d.id);
  return id;
}
function removeProspect(prospectId) {
  const p = get('SELECT * FROM draft_prospects WHERE id = ?', Number(prospectId));
  if (!p) throw badReq('Prospect not found', 404);
  if (get('SELECT 1 FROM draft_picks WHERE prospect_id = ?', p.id)) throw badReq('That prospect has been drafted. Undo the pick first.', 409);
  run('DELETE FROM draft_prospects WHERE id = ?', p.id);
  publish(p.draft_id);
}
function prospects(draftId) {
  const taken = new Map(all('SELECT prospect_id, id, team_id, overall FROM draft_picks WHERE draft_id = ? AND prospect_id IS NOT NULL', draftId).map(k => [k.prospect_id, k]));
  return all('SELECT * FROM draft_prospects WHERE draft_id = ? ORDER BY rank IS NULL, rank, last_name, first_name', draftId)
    .map(p => ({ ...p, pick: taken.get(p.id) || null, name: `${p.first_name} ${p.last_name}` }));
}

// ---------------------------------------------------------------------------
// Running the draft
// ---------------------------------------------------------------------------
function current(draftId) {
  return get('SELECT * FROM draft_picks WHERE draft_id = ? AND player_name IS NULL AND skipped = 0 ORDER BY overall LIMIT 1', draftId) || null;
}

// Seconds left for the pick on the clock (null when picks are untimed).
function remaining(d, nowMs = Date.now()) {
  if (!d.pick_seconds) return null;
  if (d.status === 'paused') return d.paused_remaining ?? d.pick_seconds;
  if (d.status !== 'live' || !d.clock_started_at) return d.pick_seconds;
  return Math.max(0, d.pick_seconds - (nowMs - d.clock_started_at) / 1000);
}

function start(draftId) {
  const d = getDraft(draftId);
  if (d.status === 'live') return;
  if (d.status === 'complete') throw badReq('This draft is complete', 409);
  tx(() => {
    if (!get('SELECT 1 FROM draft_picks WHERE draft_id = ?', d.id)) generate(d.id);
    if (!current(d.id)) throw badReq('There are no picks left', 409);
    const left = d.status === 'paused' && d.pick_seconds ? (d.paused_remaining ?? d.pick_seconds) : d.pick_seconds;
    const started = Date.now() - (d.pick_seconds ? (d.pick_seconds - left) * 1000 : 0);
    update('drafts', d.id, { status: 'live', clock_started_at: Math.round(started), paused_remaining: null });
  });
  publish(d.id, { type: 'start' });
}

function pause(draftId) {
  const d = getDraft(draftId);
  if (d.status !== 'live') return;
  update('drafts', d.id, { status: 'paused', paused_remaining: d.pick_seconds ? Math.round(remaining(d)) : null });
  publish(d.id, { type: 'pause' });
}

function resetClock(d) {
  if (d.status === 'live') update('drafts', d.id, { clock_started_at: Date.now() });
  else update('drafts', d.id, { paused_remaining: null, clock_started_at: null });
}

function advance(d) {
  if (current(d.id)) resetClock(getDraft(d.id));
  else update('drafts', d.id, { status: 'complete', clock_started_at: null, paused_remaining: null });
}

function finish(draftId) {
  const d = getDraft(draftId);
  update('drafts', d.id, { status: 'complete', clock_started_at: null, paused_remaining: null });
  publish(d.id, { type: 'complete' });
}

// data: { pick_id, prospect_id } | { pick_id, player_id } | { pick_id, first_name, last_name, position, birthdate, hometown, current_team }
function makePick(draftId, data, user) {
  const d = getDraft(draftId);
  const isAdmin = user && user.role === 'admin';
  if (!(d.status === 'live' || (isAdmin && d.status === 'paused'))) throw badReq(d.status === 'paused' ? 'The draft is paused' : 'The draft is not live', 409);
  const cur = current(d.id);
  if (!cur) throw badReq('There are no picks left', 409);
  if (data.pick_id && Number(data.pick_id) !== cur.id) throw badReq('That pick is no longer on the clock. The board has been refreshed.', 409);
  if (!isAdmin && !(user && user.role === 'team' && user.team_id === cur.team_id)) throw badReq("It's not your turn to pick", 403);

  let p;
  if (Number(data.prospect_id)) {
    const pr = get('SELECT * FROM draft_prospects WHERE id = ? AND draft_id = ?', Number(data.prospect_id), d.id);
    if (!pr) throw badReq('That prospect is not in this draft');
    p = { prospect_id: pr.id, player_id: pr.player_id, first: pr.first_name, last: pr.last_name, position: pr.position, birthdate: pr.birthdate, hometown: pr.hometown, current_team: pr.current_team };
  } else if (Number(data.player_id)) {
    const pl = get('SELECT * FROM players WHERE id = ?', Number(data.player_id));
    if (!pl) throw badReq('Player not found');
    p = { prospect_id: null, player_id: pl.id, first: pl.first_name, last: pl.last_name, position: pl.position, birthdate: pl.birthdate, hometown: pl.hometown, current_team: nul(data.current_team) };
  } else {
    const f = prospectFields(data);
    if (!f.first_name || !f.last_name) throw badReq('Enter the player’s first and last name');
    p = { prospect_id: null, player_id: null, first: f.first_name, last: f.last_name, position: f.position, birthdate: f.birthdate, hometown: f.hometown, current_team: f.current_team };
  }
  // a prospect who is also a system player counts as the same person
  if (!p.prospect_id && p.player_id) {
    const pr = get('SELECT id FROM draft_prospects WHERE draft_id = ? AND player_id = ?', d.id, p.player_id);
    if (pr) p.prospect_id = pr.id;
  }
  const name = `${p.first} ${p.last}`;
  const dup = all('SELECT * FROM draft_picks WHERE draft_id = ? AND player_name IS NOT NULL', d.id).find(k =>
    (p.prospect_id && k.prospect_id === p.prospect_id) || (p.player_id && k.player_id === p.player_id)
    || (k.player_name.toLowerCase() === name.toLowerCase() && (!k.birthdate || !p.birthdate || k.birthdate === p.birthdate)));
  if (dup) throw badReq(`${name} was already drafted (pick ${dup.overall})`, 409);

  let list = null;
  if (d.list_id) {
    list = get('SELECT * FROM player_lists WHERE id = ?', d.list_id);
    const c = list && lists.conflict(list, cur.team_id, { player_id: p.player_id, first_name: p.first, last_name: p.last, birthdate: p.birthdate });
    if (c) {
      const t = team(c.team_id);
      throw badReq(`${name} is already on the ${t ? t.city + ' ' + t.name : 'another team’s'} ${list.name}`, 409);
    }
  }

  tx(() => {
    let entryId = null;
    if (list) {
      const note = `${d.name}: round ${cur.round}, pick ${cur.overall} overall`;
      const own = all('SELECT * FROM list_entries WHERE list_id = ? AND team_id = ?', list.id, cur.team_id).find(e =>
        (p.player_id && e.player_id === p.player_id) || (!e.player_id && clean(e.first_name).toLowerCase() === p.first.toLowerCase() && clean(e.last_name).toLowerCase() === p.last.toLowerCase()));
      if (!own) {
        entryId = lists.addEntry(list.id, cur.team_id, p.player_id ? { player_id: p.player_id, current_team: p.current_team, notes: note }
          : { first_name: p.first, last_name: p.last, position: p.position, birthdate: p.birthdate, hometown: p.hometown, current_team: p.current_team, notes: note }, user, { force: true });
      }
    }
    update('draft_picks', cur.id, {
      prospect_id: p.prospect_id, player_id: p.player_id, entry_id: entryId, player_name: name, position: p.position,
      birthdate: p.birthdate, hometown: p.hometown, current_team: p.current_team, made_by: user ? user.id : null, made_at: nowISO(),
    });
    advance(d);
  });
  publish(d.id, { type: 'pick', pick: cur.id });
  return cur.id;
}

function skip(draftId, user) {
  const d = getDraft(draftId);
  const cur = current(d.id);
  if (!cur) throw badReq('There are no picks left', 409);
  tx(() => {
    update('draft_picks', cur.id, { skipped: 1, made_by: user ? user.id : null, made_at: nowISO() });
    advance(d);
  });
  publish(d.id, { type: 'skip', pick: cur.id });
}

function undo(draftId) {
  const d = getDraft(draftId);
  const last = get('SELECT * FROM draft_picks WHERE draft_id = ? AND (player_name IS NOT NULL OR skipped = 1) ORDER BY overall DESC LIMIT 1', d.id);
  if (!last) throw badReq('No picks to undo', 409);
  tx(() => {
    if (last.entry_id) run('DELETE FROM list_entries WHERE id = ?', last.entry_id);
    update('draft_picks', last.id, {
      prospect_id: null, player_id: null, entry_id: null, player_name: null, position: null, birthdate: null,
      hometown: null, current_team: null, skipped: 0, made_by: null, made_at: null,
    });
    if (d.status === 'complete') update('drafts', d.id, { status: 'paused', paused_remaining: null, clock_started_at: null });
    else resetClock(d);
  });
  publish(d.id, { type: 'undo', pick: last.id });
}

function reassign(pickId, teamId) {
  const k = get('SELECT * FROM draft_picks WHERE id = ?', Number(pickId));
  if (!k) throw badReq('Pick not found', 404);
  if (!team(Number(teamId))) throw badReq('Choose a team');
  if (k.player_name) throw badReq('That pick has been made', 409);
  update('draft_picks', k.id, { team_id: Number(teamId) });
  publish(k.draft_id);
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------
function board(draftId) {
  const d = getDraft(draftId);
  const picks = all('SELECT * FROM draft_picks WHERE draft_id = ? ORDER BY overall', d.id).map(k => ({
    ...k, team: team(k.team_id), original: k.original_team_id !== k.team_id ? team(k.original_team_id) : null,
    made: !!k.player_name || !!k.skipped,
  }));
  const cur = picks.find(k => !k.made) || null;
  const onClock = d.status === 'live' || d.status === 'paused' ? cur : null;
  const made = picks.filter(k => k.made);
  const rounds = [];
  for (const k of picks) (rounds[k.round - 1] = rounds[k.round - 1] || { round: k.round, picks: [] }).picks.push(k);
  const ord = order(d.id);
  const byTeam = ord.map(o => ({ team: o.team, picks: picks.filter(k => k.team_id === o.team_id) }));
  for (const k of picks) if (!byTeam.some(b => b.team && b.team.id === k.team_id) && k.team) byTeam.push({ team: k.team, picks: picks.filter(x => x.team_id === k.team_id) });
  return {
    draft: d, statusText: STATUS[d.status], picks, rounds: rounds.filter(Boolean), byTeam, order: ord, current: cur, onClock,
    upcoming: onClock ? picks.filter(k => !k.made && k.overall > onClock.overall).slice(0, 6) : [],
    recent: made.filter(k => !k.skipped).slice(-8).reverse(), last: made.filter(k => !k.skipped).slice(-1)[0] || null,
    remaining: onClock ? remaining(d) : null, serverNow: Date.now(),
    totals: { picks: picks.length, made: made.length },
  };
}

// Picks a team owns (for the team site and trades)
function teamPicks(teamId) {
  return all(`SELECT k.*, d.name AS draft_name, d.slug AS draft_slug, d.status AS draft_status FROM draft_picks k JOIN drafts d ON d.id = k.draft_id
    WHERE k.team_id = ? AND d.public = 1 ORDER BY d.id DESC, k.overall`, teamId).map(k => ({ ...k, original: k.original_team_id !== k.team_id ? team(k.original_team_id) : null }));
}

module.exports = {
  STATUS, getDraft, bySlug, allDrafts, create, updateDraft, order, setOrder, defaultOrder, generate,
  addProspect, removeProspect, prospects, prospectFields, current, remaining, start, pause, finish, makePick, skip, undo, reassign,
  board, teamPicks, publish,
};
