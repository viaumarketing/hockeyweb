'use strict';
// Player lists: protected lists, affiliate lists and any custom list the league creates.
// Each team keeps its own entries. An entry is a player already in the system or an
// external player (just a name and details) who can be added to the system later.

const { all, get, run, tx, insert, update } = require('../db');
const { slugify } = require('./format');

const KINDS = { protected: 'Protected list', affiliate: 'Affiliate list', custom: 'Custom list' };

function badReq(msg, status = 400) { const e = new Error(msg); e.status = status; return e; }
const clean = v => (v == null ? '' : String(v).trim());
const nul = v => clean(v) || null;

function getList(id) {
  const l = get('SELECT * FROM player_lists WHERE id = ?', Number(id));
  if (!l) throw badReq('List not found', 404);
  return l;
}
function getListBySlug(slug) {
  return get('SELECT * FROM player_lists WHERE slug = ?', String(slug)) || null;
}
function allLists() {
  return all('SELECT * FROM player_lists ORDER BY sort_order, name');
}

function listFields(b) {
  const max = Number(b.max_size);
  return {
    name: clean(b.name),
    description: nul(b.description),
    kind: KINDS[b.kind] ? b.kind : 'custom',
    max_size: Number.isInteger(max) && max > 0 ? max : null,
    exclusive: b.exclusive ? 1 : 0,
    public: b.public ? 1 : 0,
    team_editable: b.team_editable ? 1 : 0,
    locked: b.locked ? 1 : 0,
    sort_order: Number(b.sort_order) || 0,
  };
}
function createList(b) {
  const f = listFields(b);
  if (!f.name) throw badReq('Give the list a name');
  let slug = slugify(f.name) || 'list';
  if (get('SELECT id FROM player_lists WHERE slug = ?', slug)) slug += '-' + Date.now().toString(36).slice(-4);
  return insert('player_lists', { ...f, slug });
}
function updateList(id, b) {
  const l = getList(id);
  const f = listFields(b);
  if (!f.name) f.name = l.name;
  update('player_lists', l.id, f);
}

// Entries with display info; players in the system show their live details.
function entries(listId, teamId) {
  const rows = all(`SELECT e.*, p.first_name AS p_first, p.last_name AS p_last, p.position AS p_pos, p.birthdate AS p_dob, p.hometown AS p_home,
      t.city AS team_city, t.name AS team_name, t.abbr AS team_abbr, t.slug AS team_slug, u.name AS added_by_name
    FROM list_entries e JOIN teams t ON t.id = e.team_id LEFT JOIN players p ON p.id = e.player_id LEFT JOIN users u ON u.id = e.added_by
    WHERE e.list_id = ? ${teamId ? 'AND e.team_id = ?' : ''} ORDER BY t.city, t.name, COALESCE(p.last_name, e.last_name), COALESCE(p.first_name, e.first_name)`,
  ...(teamId ? [listId, teamId] : [listId]));
  return rows.map(decorate);
}
function decorate(e) {
  const sys = !!e.player_id && e.p_last != null;
  return {
    ...e,
    external: !sys,
    first: sys ? e.p_first : e.first_name,
    last: sys ? e.p_last : e.last_name,
    name: sys ? `${e.p_first} ${e.p_last}` : `${e.first_name || ''} ${e.last_name || ''}`.trim(),
    pos: sys ? e.p_pos : e.position,
    dob: sys ? e.p_dob : e.birthdate,
    home: sys ? e.p_home : e.hometown,
  };
}
function getEntry(id) {
  const e = get(`SELECT e.*, p.first_name AS p_first, p.last_name AS p_last, p.position AS p_pos, p.birthdate AS p_dob, p.hometown AS p_home
    FROM list_entries e LEFT JOIN players p ON p.id = e.player_id WHERE e.id = ?`, Number(id));
  if (!e) throw badReq('Entry not found', 404);
  return decorate(e);
}
function counts(listId) {
  const m = new Map();
  for (const r of all('SELECT team_id, COUNT(*) AS n FROM list_entries WHERE list_id = ? GROUP BY team_id', listId)) m.set(r.team_id, r.n);
  return m;
}

// Who else holds this player on an exclusive list?
function conflict(list, teamId, { player_id, first_name, last_name, birthdate }, exceptId) {
  if (!list.exclusive) return null;
  const others = all(`SELECT e.*, p.first_name AS p_first, p.last_name AS p_last, p.birthdate AS p_dob FROM list_entries e
    LEFT JOIN players p ON p.id = e.player_id WHERE e.list_id = ? AND e.team_id != ? AND e.id != ?`, list.id, teamId, exceptId || 0);
  const norm = v => clean(v).toLowerCase();
  let name = null;
  if (player_id) {
    const p = get('SELECT first_name, last_name, birthdate FROM players WHERE id = ?', player_id);
    if (p) name = { f: norm(p.first_name), l: norm(p.last_name), d: p.birthdate || '' };
  } else {
    name = { f: norm(first_name), l: norm(last_name), d: clean(birthdate) };
  }
  for (const o of others) {
    if (player_id && o.player_id === player_id) return o;
    const of = norm(o.player_id ? o.p_first : o.first_name), ol = norm(o.player_id ? o.p_last : o.last_name);
    const od = (o.player_id ? o.p_dob : o.birthdate) || '';
    // same name, and the birthdates match or one of them is unknown
    if (name && name.f && of === name.f && ol === name.l && (!od || !name.d || od === name.d)) return o;
  }
  return null;
}

function canEdit(user, list, teamId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return user.role === 'team' && user.team_id === Number(teamId) && !!list.team_editable && !list.locked;
}

// data: { player_id } or { first_name, last_name, position, birthdate, hometown, current_team }, plus notes
function addEntry(listId, teamId, data, user, { force = false } = {}) {
  const list = getList(listId);
  teamId = Number(teamId);
  if (!get('SELECT id FROM teams WHERE id = ?', teamId)) throw badReq('Choose a team');
  if (!force && !canEdit(user, list, teamId)) throw badReq(list.locked ? 'This list is locked by the league' : 'You cannot change this list', 403);
  const pid = Number(data.player_id) || null;
  const row = {
    list_id: list.id, team_id: teamId, player_id: pid, notes: nul(data.notes), added_by: user ? user.id : null,
    first_name: null, last_name: null, position: null, birthdate: null, hometown: null, current_team: nul(data.current_team),
  };
  if (pid) {
    if (!get('SELECT id FROM players WHERE id = ?', pid)) throw badReq('Player not found');
  } else {
    row.first_name = clean(data.first_name);
    row.last_name = clean(data.last_name);
    if (!row.first_name || !row.last_name) throw badReq('First and last name are required');
    row.position = ['C', 'LW', 'RW', 'F', 'D', 'G'].includes(clean(data.position).toUpperCase()) ? clean(data.position).toUpperCase() : null;
    row.birthdate = /^\d{4}-\d{2}-\d{2}$/.test(clean(data.birthdate)) ? clean(data.birthdate) : null;
    row.hometown = nul(data.hometown);
  }
  const mine = all('SELECT * FROM list_entries WHERE list_id = ? AND team_id = ?', list.id, teamId);
  if (pid && mine.some(e => e.player_id === pid)) throw badReq('That player is already on this list');
  if (!pid && mine.some(e => !e.player_id && clean(e.first_name).toLowerCase() === row.first_name.toLowerCase() && clean(e.last_name).toLowerCase() === row.last_name.toLowerCase()
    && (!e.birthdate || !row.birthdate || e.birthdate === row.birthdate))) throw badReq('That player is already on this list');
  if (list.max_size && mine.length >= list.max_size && !force) throw badReq(`This list is full (${list.max_size} players per team)`);
  const c = conflict(list, teamId, row);
  if (c && !force) {
    const t = get('SELECT city, name FROM teams WHERE id = ?', c.team_id);
    throw badReq(user && user.role === 'admin' || list.public ? `Already on the ${t.city} ${t.name} ${list.name}` : `That player is already on another team's ${list.name}`, 409);
  }
  return insert('list_entries', row);
}

function updateEntry(entryId, data, user) {
  const e = getEntry(entryId);
  const list = getList(e.list_id);
  if (!canEdit(user, list, e.team_id)) throw badReq('You cannot change this list', 403);
  const f = { notes: nul(data.notes), current_team: nul(data.current_team) };
  if (e.external) {
    if ('first_name' in data && clean(data.first_name)) f.first_name = clean(data.first_name);
    if ('last_name' in data && clean(data.last_name)) f.last_name = clean(data.last_name);
    if ('position' in data) f.position = ['C', 'LW', 'RW', 'F', 'D', 'G'].includes(clean(data.position).toUpperCase()) ? clean(data.position).toUpperCase() : null;
    if ('birthdate' in data) f.birthdate = /^\d{4}-\d{2}-\d{2}$/.test(clean(data.birthdate)) ? clean(data.birthdate) : null;
    if ('hometown' in data) f.hometown = nul(data.hometown);
  }
  update('list_entries', e.id, f);
}

function removeEntry(entryId, user) {
  const e = getEntry(entryId);
  const list = getList(e.list_id);
  if (!canEdit(user, list, e.team_id)) throw badReq(list.locked ? 'This list is locked by the league' : 'You cannot change this list', 403);
  run('DELETE FROM list_entries WHERE id = ?', e.id);
  return e;
}

// Turn an external entry into a player record in the system (keeps the entry, now linked).
function linkEntry(entryId) {
  const e = getEntry(entryId);
  if (!e.external) return e.player_id;
  return tx(() => {
    const pid = insert('players', { first_name: e.first_name, last_name: e.last_name, position: e.position || 'F', birthdate: e.birthdate, hometown: e.hometown });
    update('list_entries', e.id, { player_id: pid });
    return pid;
  });
}

// Affiliate call-up: put the player on the team's roster for the season as an AP player.
function callUp(entryId, seasonId, number) {
  const e = getEntry(entryId);
  return tx(() => {
    const pid = e.external ? linkEntry(e.id) : e.player_id;
    run(`INSERT INTO roster (season_id, team_id, player_id, number, status) VALUES (?, ?, ?, ?, 'AP')
      ON CONFLICT(season_id, team_id, player_id) DO UPDATE SET status = CASE WHEN roster.status IN ('released', 'traded') THEN 'AP' ELSE roster.status END,
      number = COALESCE(excluded.number, roster.number)`, seasonId, e.team_id, pid, nul(number));
    return pid;
  });
}

// Used by trades: move an entry (a player's rights) to another team.
function moveEntry(entryId, toTeamId) {
  run('UPDATE list_entries SET team_id = ? WHERE id = ?', Number(toTeamId), Number(entryId));
}

// Lists a player is on (for player pages and trade checks)
function listsForPlayer(playerId) {
  return all(`SELECT e.*, l.name AS list_name, l.slug AS list_slug, l.public, l.kind, t.city, t.name AS team_name, t.abbr
    FROM list_entries e JOIN player_lists l ON l.id = e.list_id JOIN teams t ON t.id = e.team_id WHERE e.player_id = ? ORDER BY l.sort_order`, Number(playerId));
}

module.exports = {
  KINDS, getList, getListBySlug, allLists, createList, updateList, entries, getEntry, counts, addEntry, updateEntry, removeEntry,
  linkEntry, callUp, moveEntry, listsForPlayer, canEdit, conflict,
};
