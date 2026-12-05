'use strict';
// Backups of the league database: a copy every day in DATA_DIR/backups (the last 7 are kept),
// and a fresh copy on demand for the league office to download. VACUUM INTO writes a complete,
// consistent copy while the site keeps running (copying the files of a live database doesn't).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, DATA_DIR } = require('../db');

const DIR = path.join(DATA_DIR, 'backups');
const KEEP = 7;
const NAME = /^league-\d{4}-\d{2}-\d{2}\.db$/;

function snapshot(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

// a fresh copy for a download, in a file of its own; the caller removes it when sent
function fresh() {
  return snapshot(path.join(DIR, `download-${crypto.randomBytes(8).toString('hex')}.db`));
}

function list() {
  try {
    return fs.readdirSync(DIR).filter(f => NAME.test(f)).sort().reverse()
      .map(f => { const st = fs.statSync(path.join(DIR, f)); return { name: f, size: st.size, at: st.mtime }; });
  } catch { return []; }
}
const fileFor = name => (NAME.test(String(name)) && fs.existsSync(path.join(DIR, name)) ? path.join(DIR, name) : null);

// today's copy, unless it's there already; copies older than the last 7 are removed
function daily() {
  const { todayISO } = require('./format');
  const day = todayISO(require('./settings').getSettings().timezone);
  const file = path.join(DIR, `league-${day}.db`);
  if (fs.existsSync(file)) return null;
  snapshot(file);
  for (const old of list().slice(KEEP)) fs.rmSync(path.join(DIR, old.name), { force: true });
  // a download that was cut off leaves its copy behind
  for (const f of fs.readdirSync(DIR)) {
    if (f.startsWith('download-') && Date.now() - fs.statSync(path.join(DIR, f)).mtimeMs > 3600e3) fs.rmSync(path.join(DIR, f), { force: true });
  }
  return file;
}

let timer = null;
function start() {
  if (timer) return;
  const tick = () => { try { daily(); } catch (e) { console.error('Backup failed:', e.message); } };
  setTimeout(tick, 60 * 1000).unref();
  timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref();
}

module.exports = { snapshot, fresh, list, fileFor, daily, start, DIR, KEEP };
