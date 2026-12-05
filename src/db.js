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
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('games', 'series_id', 'INTEGER REFERENCES playoff_series(id) ON DELETE SET NULL');
addColumn('games', 'auto_cancelled', 'INTEGER NOT NULL DEFAULT 0');   // "if necessary" game not needed: series already decided
addColumn('game_events', 'penalty_class_id', 'INTEGER REFERENCES penalty_classes(id) ON DELETE SET NULL');
addColumn('game_events', 'served_by_id', 'INTEGER REFERENCES players(id) ON DELETE SET NULL');   // who sits a bench or goalie penalty
addColumn('games', 'clock_mode', "TEXT NOT NULL DEFAULT 'run'");   // 'run': the scorekeeper runs the clock; 'arena': times are typed from the arena clock
addColumn('teams', 'stream_url', 'TEXT');   // where the team's games are streamed: its channel, or its rink's camera page
addColumn('games', 'stream_url', 'TEXT');   // this game's own stream or video, when it has one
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

// Data version: bumped on every write so computed stats can be cached safely.
let version = 1;
const getVersion = () => version;
const bump = () => { version++; };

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

module.exports = { db, all, get, run, tx, insert, update, getVersion, bump, fold, words, searchWords, startsLike, DATA_DIR, UPLOAD_DIR, DB_PATH };
