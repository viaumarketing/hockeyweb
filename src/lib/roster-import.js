'use strict';
// Roster import from a spreadsheet: reads the usual column names, changes only the cells that
// have something in them, finds players already in the system, and says what it will do before
// it does it.
const { all, get, run, tx, insert, update } = require('../db');
const csv = require('./csv');

// header (lower case, letters and digits only) -> field
const HEADERS = {
  number: 'number', no: 'number', num: 'number', jersey: 'number', jerseyno: 'number', jerseynumber: 'number', sweater: 'number', '': 'number',
  firstname: 'first_name', first: 'first_name', givenname: 'first_name',
  lastname: 'last_name', last: 'last_name', surname: 'last_name', familyname: 'last_name',
  name: 'name', player: 'name', playername: 'name', fullname: 'name',
  position: 'position', pos: 'position',
  shoots: 'shoots', shot: 'shoots', catches: 'shoots', hand: 'shoots', handedness: 'shoots', shootscatches: 'shoots',
  birthdate: 'birthdate', dob: 'birthdate', dateofbirth: 'birthdate', born: 'birthdate', birthday: 'birthdate',
  hometown: 'hometown', city: 'hometown', from: 'hometown',
  height: 'height', ht: 'height', weight: 'weight', wt: 'weight', weightlbs: 'weight',
  status: 'status',
};
const LABELS = { number: 'number', position: 'position', shoots: 'shoots', birthdate: 'birthdate', hometown: 'hometown', height: 'height', weight: 'weight', status: 'status' };

const POSITIONS = { C: 'C', CENTER: 'C', CENTRE: 'C', LW: 'LW', LEFTWING: 'LW', RW: 'RW', RIGHTWING: 'RW', F: 'F', FWD: 'F', FORWARD: 'F', W: 'F', WING: 'F',
  D: 'D', DEF: 'D', DEFENCE: 'D', DEFENSE: 'D', DEFENCEMAN: 'D', DEFENSEMAN: 'D', LD: 'D', RD: 'D', G: 'G', GOALIE: 'G', GOALTENDER: 'G', GK: 'G' };
const STATUSES = { ACTIVE: 'active', AP: 'AP', AFFILIATE: 'AP', INJURED: 'injured', IR: 'injured', SUSPENDED: 'suspended', RELEASED: 'released' };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

const pad = n => String(n).padStart(2, '0');
function isoDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y > 1900 && y < 2100 ? `${y}-${pad(m)}-${pad(d)}` : null;
}
// Dates people type: 2006-03-14, 2006/3/14, 14/03/2006 or 3/14/2006 when the day gives it away,
// Mar 14 2006, 14 March 2006. 03/04/2006 could be either, so it's refused rather than guessed.
function parseDate(v) {
  const s = String(v).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12 && b <= 12) return isoDate(y, b, a);
    if (b > 12 && a <= 12) return isoDate(y, a, b);
    if (a === b) return isoDate(y, a, b);
    return null;
  }
  const mon = w => MONTHS[w.toLowerCase().slice(0, 4)] || MONTHS[w.toLowerCase().slice(0, 3)];
  m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})$/);
  if (m && mon(m[1])) return isoDate(+m[3], mon(m[1]), +m[2]);
  m = s.match(/^(\d{1,2}) ([A-Za-z]{3,9})\.?,? (\d{4})$/);
  if (m && mon(m[2])) return isoDate(+m[3], mon(m[2]), +m[1]);
  return null;
}

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// One spreadsheet row -> the fields it gives (only those with something in them) and problems.
function readRow(raw) {
  const f = {}, problems = [];
  let name = raw.name;
  if (name && !(raw.first_name && raw.last_name)) {
    name = name.trim();
    if (name.includes(',')) { const [l, ...r] = name.split(','); f.last_name = l.trim(); f.first_name = r.join(',').trim(); }
    else { const parts = name.split(/\s+/); f.first_name = parts[0]; f.last_name = parts.slice(1).join(' '); }
  }
  if (raw.first_name) f.first_name = raw.first_name;
  if (raw.last_name) f.last_name = raw.last_name;
  if (raw.number) {
    const n = raw.number.replace(/^#/, '').trim();
    if (/^\d{1,2}$/.test(n)) f.number = n; else problems.push(`number "${raw.number}" isn't a jersey number`);   // "00" and "0" are different numbers
  }
  if (raw.position) {
    const p = POSITIONS[raw.position.toUpperCase().replace(/[^A-Z]/g, '')];
    if (p) f.position = p; else problems.push(`position "${raw.position}" isn't one of C, LW, RW, F, D, G`);
  }
  if (raw.shoots) {
    const c = raw.shoots.trim().toUpperCase()[0];
    if (c === 'L' || c === 'R') f.shoots = c; else problems.push(`shoots "${raw.shoots}" isn't L or R`);
  }
  if (raw.birthdate) {
    const d = parseDate(raw.birthdate);
    if (d) f.birthdate = d; else problems.push(`birthdate "${raw.birthdate}" wasn't understood (write it as 2006-03-14)`);
  }
  if (raw.hometown) f.hometown = raw.hometown;
  if (raw.height) f.height = raw.height;
  if (raw.weight) {
    const w = Number(String(raw.weight).replace(/\s*(lbs?|pounds)\.?$/i, ''));
    if (w > 0 && w < 500) f.weight = Math.round(w); else problems.push(`weight "${raw.weight}" isn't a number of pounds`);
  }
  if (raw.status) {
    const s = STATUSES[raw.status.toUpperCase().replace(/[^A-Z]/g, '')];
    if (s) f.status = s; else problems.push(`status "${raw.status}" isn't active, AP, injured, suspended or released`);
  }
  return { f, problems };
}

// What the import will do, row by row, without changing anything.
function plan(text, teamId, seasonId) {
  const rows = csv.parse(text);
  if (!rows.length) return { error: 'The file is empty.' };
  const fields = rows[0].map(h => {
    const k = h.trim().toLowerCase();
    return HEADERS[k === '#' ? '' : k.replace(/[^a-z0-9]/g, '')] || null;
  });
  const ignored = rows[0].filter((h, i) => !fields[i] && h.trim());
  if (!fields.includes('last_name') && !fields.includes('name')) {
    return { error: `No column for the players' names was found. The first row needs headings such as "First name" and "Last name" (or "Name"). It has: ${rows[0].filter(h => h.trim()).join(', ') || 'nothing'}.` };
  }
  const roster = all(`SELECT r.*, p.first_name, p.last_name, p.position, p.shoots, p.birthdate, p.hometown, p.height, p.weight
    FROM roster r JOIN players p ON p.id = r.player_id WHERE r.team_id = ?`, teamId);
  const seen = new Set();
  const out = [];
  rows.slice(1).forEach((cells, i) => {
    const raw = {};
    fields.forEach((k, j) => { if (k && cells[j] != null && String(cells[j]).trim() !== '' && !raw[k]) raw[k] = String(cells[j]).trim(); });
    const { f, problems } = readRow(raw);
    const line = i + 2;
    if (!f.first_name || !f.last_name) { out.push({ line, kind: 'skip', why: 'no first and last name' }); return; }
    const who = `${f.first_name} ${f.last_name}`;
    const key = fold(who);
    if (seen.has(key)) { out.push({ line, who, kind: 'skip', why: 'this player is already on an earlier line' }); return; }
    seen.add(key);
    // the same player: on this team's roster before (any season), or same name and birthdate anywhere
    const mine = roster.filter(r => fold(`${r.first_name} ${r.last_name}`) === key && (!f.birthdate || !r.birthdate || r.birthdate === f.birthdate));
    let player = mine.length ? get('SELECT * FROM players WHERE id = ?', (mine.find(r => r.season_id === seasonId) || mine[0]).player_id) : null;
    if (!player && f.birthdate) {
      player = all('SELECT * FROM players WHERE birthdate = ?', f.birthdate).find(p => fold(`${p.first_name} ${p.last_name}`) === key) || null;
    }
    const playerChanges = {}, notes = [...problems];
    const P = ['position', 'shoots', 'birthdate', 'hometown', 'height', 'weight'];
    if (player) {
      for (const k of P) if (f[k] !== undefined && String(f[k]) !== String(player[k] ?? '')) playerChanges[k] = f[k];
      if (f.first_name !== player.first_name) playerChanges.first_name = f.first_name;   // a fixed spelling or accent
      if (f.last_name !== player.last_name) playerChanges.last_name = f.last_name;
    }
    const row = player ? get('SELECT * FROM roster WHERE season_id = ? AND team_id = ? AND player_id = ?', seasonId, teamId, player.id) : null;
    const rosterChanges = {};
    if (f.number !== undefined && (!row || String(row.number ?? '') !== f.number)) rosterChanges.number = f.number;
    if (f.status !== undefined && (!row || row.status !== f.status)) rosterChanges.status = f.status;
    // someone else in the system with this name: worth a look before a new player is made
    let maybe = null;
    if (!player) {
      const same = all('SELECT p.*, (SELECT t.abbr FROM roster r JOIN teams t ON t.id = r.team_id WHERE r.player_id = p.id ORDER BY r.season_id DESC, r.id DESC LIMIT 1) AS team FROM players p WHERE lower(p.last_name) = lower(?)', f.last_name)
        .filter(p => fold(`${p.first_name} ${p.last_name}`) === key);
      if (same.length) maybe = same.map(p => [p.birthdate ? 'born ' + p.birthdate.slice(0, 4) : null, p.team].filter(Boolean).join(', ') || 'no details').join('; ');
    }
    // a player can only be active on one team at a time (an affiliate, AP, can also dress for another)
    const elsewhere = player && !row && f.status !== 'AP' && get(`SELECT t.city, t.name FROM roster r JOIN teams t ON t.id = r.team_id
      WHERE r.season_id = ? AND r.player_id = ? AND r.team_id != ? AND r.status NOT IN ('released', 'traded', 'AP')`, seasonId, player.id, teamId);
    if (elsewhere) {
      out.push({ line, who, kind: 'skip', why: `on the ${elsewhere.city} ${elsewhere.name} roster this season. Move them with the Move button on that roster, or give them status AP here` });
      return;
    }
    out.push({
      line, who, f, notes, maybe,
      kind: !player ? 'new' : !row ? 'add' : Object.keys(playerChanges).length || Object.keys(rosterChanges).length ? 'update' : 'same',
      player: player && { id: player.id }, rosterId: row && row.id, playerChanges, rosterChanges,
    });
  });
  return { rows: out, ignored, counts: count(out) };
}
function count(rows) {
  const c = { new: 0, add: 0, update: 0, same: 0, skip: 0 };
  for (const r of rows) c[r.kind]++;
  return c;
}

// Carry out a plan made by plan().
function apply(p, teamId, seasonId) {
  let done = 0;
  tx(() => {
    for (const r of p.rows) {
      if (r.kind === 'skip' || r.kind === 'same') continue;
      let pid = r.player && r.player.id;
      if (!pid) {
        const f = r.f;
        pid = insert('players', { first_name: f.first_name, last_name: f.last_name, position: f.position || 'F', shoots: f.shoots || null, birthdate: f.birthdate || null, hometown: f.hometown || null, height: f.height || null, weight: f.weight || null });
      } else if (Object.keys(r.playerChanges).length) update('players', pid, r.playerChanges);
      if (r.rosterId) { if (Object.keys(r.rosterChanges).length) update('roster', r.rosterId, r.rosterChanges); }
      else run('INSERT INTO roster (season_id, team_id, player_id, number, status) VALUES (?, ?, ?, ?, ?)', seasonId, teamId, pid, r.f.number || null, r.f.status || 'active');
      done++;
    }
  });
  return { done };
}

module.exports = { plan, apply, parseDate, readRow, LABELS };
