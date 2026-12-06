'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'league.db');
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// Name search that ignores case and accents: fold('Gagné') is 'gagne', and words('Marc-Antoine Gagné') is
// ' marc antoine gagne ', so LIKE '% gag%' finds a word that starts with what was typed.
const fold = s => (s == null ? null : String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
const words = s => (s == null ? null : ` ${fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `);
db.function('fold', { deterministic: true }, fold);
db.function('words', { deterministic: true }, words);
// What someone typed, as folded words (at most 4), and as LIKE patterns that each match the start of a word
const searchWords = q => String(q || '').split(/\s+/).map(w => words(w).trim()).filter(Boolean).slice(0, 4);
const startsLike = q => searchWords(q).map(w => `% ${w}%`);

// Columns added after the first release: add them to databases created before.
function addColumn(table, col, def) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  return true;
}
addColumn('games', 'series_id', 'INTEGER REFERENCES playoff_series(id) ON DELETE SET NULL');
addColumn('games', 'auto_cancelled', 'INTEGER NOT NULL DEFAULT 0');   // "if necessary" game not needed: series already decided
addColumn('game_events', 'penalty_class_id', 'INTEGER REFERENCES penalty_classes(id) ON DELETE SET NULL');
addColumn('game_events', 'served_by_id', 'INTEGER REFERENCES players(id) ON DELETE SET NULL');   // who sits a bench or goalie penalty
addColumn('games', 'clock_mode', "TEXT NOT NULL DEFAULT 'run'");   // 'run': the scorekeeper runs the clock; 'arena': times are typed from the arena clock
addColumn('teams', 'stream_url', 'TEXT');   // where the team's games are streamed: its channel, or its rink's camera page
addColumn('games', 'stream_url', 'TEXT');   // this game's own stream or video, when it has one
// a fan confirms their address from the email the site sends; accounts the office made count as confirmed
if (addColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0')) db.exec("UPDATE users SET email_verified = 1 WHERE role != 'fan'");
addColumn('users', 'last_login_at', 'INTEGER');
addColumn('teams', 'camera_id', 'INTEGER REFERENCES cameras(id) ON DELETE SET NULL');   // the camera at the team's rink: it streams their home games
addColumn('games', 'camera_id', 'INTEGER REFERENCES cameras(id) ON DELETE SET NULL');   // another camera for this game (a neutral rink)
addColumn('games', 'free_video', 'INTEGER NOT NULL DEFAULT 0');   // free to watch with an account when video needs a pass
addColumn('users', 'stripe_customer', 'TEXT');   // the fan at the payment service: "test:cus_..." or "live:cus_..."
addColumn('users', 'alerts', 'TEXT');   // which alerts the user wants, JSON (notify.js); empty: the defaults
addColumn('seasons', 'games_per_team', 'INTEGER');   // regular-season games each team plays, when the schedule doesn't have them all yet (clinch.js)
// the result is official: the referee signed the game sheet, or the league office confirmed it (officials.js)
addColumn('games', 'official_at', 'INTEGER');
addColumn('games', 'official_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
// two-step sign-in (totp.js): the code app's secret, whether it's on and since when, the time step of
// the last code used (each code works once), the backup codes (hashed), and a secret being set up
addColumn('users', 'totp_secret', 'TEXT');
addColumn('users', 'totp_on', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_at', 'INTEGER');
addColumn('users', 'totp_step', 'INTEGER');
addColumn('users', 'totp_backup', 'TEXT');
addColumn('users', 'totp_pending', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS games_series ON games(series_id)');

// Links typed in the office show on the public sites, so they must be web addresses: "www.x.ca"
// becomes "https://www.x.ca" and anything else (a javascript: link, a bare name) is dropped. Saving
// checks this too; this puts right what was saved before it did.
for (const [t, cols] of [['teams', ['website', 'facebook', 'instagram', 'twitter', 'youtube', 'tickets_url', 'stream_url']], ['games', ['stream_url']], ['sponsors', ['url']]]) {
  for (const c of cols) {
    db.exec(`UPDATE ${t} SET ${c} = 'https://' || trim(${c}) WHERE trim(${c}) LIKE 'www.%'`);
    db.exec(`UPDATE ${t} SET ${c} = NULL WHERE ${c} IS NOT NULL AND trim(${c}) NOT LIKE 'http://%' AND trim(${c}) NOT LIKE 'https://%'`);
  }
}

// Data version: bumped on every write so computed stats can be cached safely. Live scoring changes
// one season's games only: writes made inside inSeason(id, fn) leave the stats cached for other
// seasons as they are, and that season's standings and stats too while the game is still being
// played (they count final games only). Any other write counts as a change to everything.
let version = 1, shared = 1, scope = null, hush = 0;
const seasonVersions = new Map(), resultVersions = new Map();
const getVersion = () => version;
function bump() {
  if (hush) return;
  version++;
  if (scope === null) shared = version;
  else seasonVersions.set(scope, version);
}
const seasonId = id => { const n = Number(id); return Number.isInteger(n) && n > 0 ? n : null; };
// the version a season's games, or its final results, last changed at
const versionIn = (m, id) => { const sid = seasonId(id); return sid ? Math.max(shared, m.get(sid) || 0) : version; };
const seasonVersion = id => versionIn(seasonVersions, id);
const resultsVersion = id => versionIn(resultVersions, id);
// fn runs at once (no awaiting) and writes only to season id's games: their scores, events, shots,
// lineups and player stats, or the other games of a playoff series. Asked afterwards, unchanged()
// says whether the season's final results are as they were (a shot or the clock in a game still
// being played); without it, or when fn fails, they count as changed.
function inSeason(id, fn, unchanged) {
  const prev = scope, sid = seasonId(id), v0 = version;
  // not a season, or inside another season's changes: a change to everything
  scope = sid && (prev === null || prev === sid) ? sid : null;
  let done = false;
  try {
    const r = fn();
    done = true;
    return r;
  } finally {
    if (scope !== null && version !== v0 && !(done && unchanged && unchanged())) resultVersions.set(scope, version);
    scope = prev;
  }
}

// Writes that no cached page or stat reads (sign-ins, emailed links, followed teams, the email log)
// leave the data version alone, so thousands of fans signing in don't make the site recompute.
function quiet(fn) {
  hush++;
  try { return fn(); } finally { hush--; }
}

const stmts = new Map();
function stmt(sql) {
  let s = stmts.get(sql);
  if (!s) { s = db.prepare(sql); stmts.set(sql, s); }
  return s;
}
const all = (sql, ...p) => stmt(sql).all(...p);
const get = (sql, ...p) => stmt(sql).get(...p);
function run(sql, ...p) { bump(); return stmt(sql).run(...p); }

// One transaction around fn; a tx() inside another just runs as part of the outer one.
let depth = 0;
function tx(fn) {
  if (depth > 0) return fn();
  db.exec('BEGIN');   // if this fails, nothing has started and nothing needs undoing
  depth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    // SQLite may already have rolled back (a full disk, say): keep the error that caused it
    try { db.exec('ROLLBACK'); } catch { /* already ended */ }
    throw e;
  } finally {
    depth--;
    bump();
  }
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
function checkIdent(...names) {
  for (const n of names) if (!IDENT.test(n)) throw new Error('Bad identifier: ' + n);
}

function insert(table, obj) {
  const keys = Object.keys(obj);
  checkIdent(table, ...keys);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  return Number(run(sql, ...keys.map(k => norm(obj[k]))).lastInsertRowid);
}

function update(table, id, obj) {
  const keys = Object.keys(obj);
  if (!keys.length) return;
  checkIdent(table, ...keys);
  const sql = `UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`;
  run(sql, ...keys.map(k => norm(obj[k])), id);
}

function norm(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

module.exports = { db, all, get, run, tx, insert, update, getVersion, seasonVersion, resultsVersion, inSeason, quiet, bump, fold, words, searchWords, startsLike, DATA_DIR, UPLOAD_DIR, DB_PATH };
