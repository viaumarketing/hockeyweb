'use strict';
// Keys the site keeps for outside services: the video signing key, the video webhook's secret.
// They live in their own table, away from the settings every page reads, and are never shown.
const { get, run, quiet } = require('../db');

const mem = new Map();

function getSecret(key) {
  if (mem.has(key)) return mem.get(key);
  const r = get('SELECT value FROM secrets WHERE key = ?', key);
  let v = null;
  if (r) { try { v = JSON.parse(r.value); } catch { v = null; } }
  mem.set(key, v);
  return v;
}

function setSecret(key, value) {
  quiet(() => {
    if (value == null) run('DELETE FROM secrets WHERE key = ?', key);
    else run('INSERT INTO secrets (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', key, JSON.stringify(value), Date.now());
  });
  mem.set(key, value == null ? null : value);
}

module.exports = { getSecret, setSecret };
