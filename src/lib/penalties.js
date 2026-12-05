'use strict';
// Penalty types: the lengths a penalty can get (minor, major...) and the infractions
// (tripping, hooking...) the scorekeeper picks from. The league edits both under
// Admin → Penalty Types.

const { all, get, run, insert, update, tx, getVersion } = require('../db');

// name, minutes, power play, review
const DEFAULT_CLASSES = [
  ['Minor', 2, 1, 0],
  ['Double minor', 4, 1, 0],
  ['Major', 5, 1, 0],
  ['Misconduct', 10, 0, 0],
  ['Game misconduct', 20, 0, 1],
  ['Match penalty', 20, 0, 1],
];
// name, usual length, review
const DEFAULT_TYPES = [
  ['Abuse of Officials', 'Game misconduct', 1], ['Boarding', 'Minor', 0], ['Charging', 'Minor', 0],
  ['Checking from Behind', 'Minor', 0], ['Cross-Checking', 'Minor', 0], ['Delay of Game', 'Minor', 0],
  ['Diving / Embellishment', 'Minor', 0], ['Elbowing', 'Minor', 0], ['Fighting', 'Major', 0],
  ['Game Misconduct', 'Game misconduct', 0], ['Head Contact', 'Minor', 0], ['High-Sticking', 'Minor', 0],
  ['Holding', 'Minor', 0], ['Holding the Stick', 'Minor', 0], ['Hooking', 'Minor', 0],
  ['Instigator', 'Minor', 0], ['Interference', 'Minor', 0], ['Kneeing', 'Minor', 0],
  ['Misconduct', 'Misconduct', 0], ['Roughing', 'Minor', 0], ['Slashing', 'Minor', 0],
  ['Spearing', 'Major', 0], ['Too Many Men', 'Minor', 0], ['Tripping', 'Minor', 0],
  ['Unsportsmanlike Conduct', 'Minor', 0],
];

function ensureDefaults() {
  tx(() => {
    if (!get('SELECT COUNT(*) AS n FROM penalty_classes').n) {
      for (const [name, minutes, pp, review] of DEFAULT_CLASSES) insert('penalty_classes', { name, minutes, power_play: pp, review, active: 1 });
    }
    if (!get('SELECT COUNT(*) AS n FROM penalty_types').n) {
      const byName = new Map(all('SELECT id, name FROM penalty_classes').map(c => [c.name, c.id]));
      for (const [name, cls, review] of DEFAULT_TYPES) insert('penalty_types', { name, class_id: byName.get(cls) || null, review, active: 1 });
    }
  });
}

// Penalties recorded before lengths existed: link each to the length with its minutes.
function backfill() {
  run(`UPDATE game_events SET penalty_class_id = (SELECT c.id FROM penalty_classes c WHERE c.minutes = game_events.pim ORDER BY c.active DESC, c.id LIMIT 1)
    WHERE type = 'penalty' AND penalty_class_id IS NULL AND pim IS NOT NULL`);
}
ensureDefaults();
backfill();

let cache = null, cacheV = 0;
function data() {
  if (cache && cacheV === getVersion()) return cache;
  const classes = all('SELECT * FROM penalty_classes ORDER BY minutes, id');
  const types = all('SELECT * FROM penalty_types ORDER BY name COLLATE NOCASE');
  const classById = new Map(classes.map(c => [c.id, c]));
  const typeByName = new Map(types.map(t => [t.name.toLowerCase(), t]));
  for (const t of types) t.cls = classById.get(t.class_id) || null;
  cache = { classes, types, classById, typeByName };
  cacheV = getVersion();
  return cache;
}

const classes = ({ activeOnly } = {}) => data().classes.filter(c => !activeOnly || c.active);
const types = ({ activeOnly } = {}) => data().types.filter(t => !activeOnly || t.active);
const getClass = id => data().classById.get(Number(id)) || null;
const typeByName = name => data().typeByName.get(String(name || '').trim().toLowerCase()) || null;

// The length a recorded penalty got. Penalties entered before lengths existed are
// matched on their minutes.
function classFor(e) {
  if (!e) return null;
  const d = data();
  if (e.penalty_class_id && d.classById.has(e.penalty_class_id)) return d.classById.get(e.penalty_class_id);
  const pim = Number(e.pim);
  return d.classes.find(c => c.minutes === pim && c.active) || d.classes.find(c => c.minutes === pim) || null;
}

// Does this penalty give the other team a power play?
function powerPlay(e) {
  const c = classFor(e);
  return c ? !!c.power_play : [2, 4, 5].includes(Number(e.pim));
}

// Should the league look at this penalty for a suspension?
function needsReview(e) {
  const c = classFor(e);
  const t = typeByName(e.infraction);
  return !!((c && c.review) || (t && t.review));
}

// Shown next to the infraction when it isn't the length the infraction usually gets
// ("Roughing · Major"), so the usual "Tripping" stays uncluttered.
function lengthNote(e) {
  const c = classFor(e);
  if (!c) return '';
  const t = typeByName(e.infraction);
  if (t && t.class_id === c.id) return '';
  if (!t && c.minutes === Math.min(...data().classes.map(x => x.minutes))) return '';
  if (String(e.infraction || '').toLowerCase() === c.name.toLowerCase()) return '';
  return c.name;
}

// Validate a penalty from the console or an admin form: returns { pim, penalty_class_id, infraction }.
function resolve(d) {
  let infraction = String(d.infraction || '').trim().slice(0, 80) || 'Penalty';
  const t = typeByName(infraction);
  if (t) infraction = t.name;
  let c = d.penalty_class_id ? getClass(d.penalty_class_id) : null;
  if (!c && d.pim == null && t && t.cls) c = t.cls;
  if (c) return { pim: c.minutes, penalty_class_id: c.id, infraction };
  const pim = Math.max(0, Math.min(25, Number(d.pim) || 2));
  const m = classFor({ pim });
  return { pim, penalty_class_id: m ? m.id : null, infraction };
}

// ---------------------------------------------------------------------------
// Admin edits
// ---------------------------------------------------------------------------
function bad(msg) { const e = new Error(msg); e.status = 400; return e; }
const flag = v => (Array.isArray(v) ? v[v.length - 1] : v) === '1' || v === 'on' || v === true;
const cleanName = v => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 60);

function usage() {
  const byClass = new Map(all("SELECT penalty_class_id AS id, COUNT(*) AS n FROM game_events WHERE type = 'penalty' AND penalty_class_id IS NOT NULL GROUP BY penalty_class_id").map(r => [r.id, r.n]));
  const byName = new Map(all("SELECT LOWER(infraction) AS k, COUNT(*) AS n FROM game_events WHERE type = 'penalty' GROUP BY LOWER(infraction)").map(r => [r.k, r.n]));
  return { byClass, byName };
}

// rows: [{ id, name, minutes, power_play, review, active }]
function saveClasses(rows) {
  tx(() => {
    for (const r of rows) {
      const name = cleanName(r.name);
      const minutes = Math.floor(Number(r.minutes));
      if (!name) throw bad('Every penalty length needs a name');
      if (!(minutes >= 0 && minutes <= 25)) throw bad(`${name}: minutes must be between 0 and 25`);
      const f = { name, minutes, power_play: flag(r.power_play) ? 1 : 0, review: flag(r.review) ? 1 : 0, active: flag(r.active) ? 1 : 0 };
      if (r.id) { if (!getClass(r.id)) throw bad('Unknown penalty length'); update('penalty_classes', Number(r.id), f); } else insert('penalty_classes', f);
    }
    if (!get('SELECT COUNT(*) AS n FROM penalty_classes WHERE active = 1').n) throw bad('Keep at least one penalty length turned on');
  });
}

function deleteClass(id) {
  const c = getClass(id);
  if (!c) throw bad('Unknown penalty length');
  const used = get("SELECT COUNT(*) AS n FROM game_events WHERE type = 'penalty' AND penalty_class_id = ?", c.id).n;
  if (used) throw bad(`${c.name} has been called ${used} time(s). Turn it off instead of deleting it.`);
  if (get('SELECT COUNT(*) AS n FROM penalty_classes WHERE active = 1 AND id != ?', c.id).n === 0) throw bad('Keep at least one penalty length');
  run('DELETE FROM penalty_classes WHERE id = ?', c.id);
}

// rows: [{ id, name, class_id, review, active }]. Renaming an infraction also renames it in past games.
function saveTypes(rows) {
  tx(() => {
    const seen = new Set();
    for (const r of rows) {
      const name = cleanName(r.name);
      if (!name) throw bad('Every infraction needs a name');
      if (seen.has(name.toLowerCase())) throw bad(`"${name}" is listed twice`);
      seen.add(name.toLowerCase());
      const classId = r.class_id ? Number(r.class_id) : null;
      if (classId && !getClass(classId)) throw bad('Unknown penalty length');
      const f = { name, class_id: classId, review: flag(r.review) ? 1 : 0, active: flag(r.active) ? 1 : 0 };
      if (r.id) {
        const old = get('SELECT * FROM penalty_types WHERE id = ?', Number(r.id));
        if (!old) throw bad('Unknown infraction');
        const clash = get('SELECT id FROM penalty_types WHERE name = ? AND id != ?', name, old.id);
        if (clash) throw bad(`"${name}" already exists`);
        update('penalty_types', old.id, f);
        if (old.name !== name) run("UPDATE game_events SET infraction = ? WHERE type = 'penalty' AND infraction = ? COLLATE NOCASE", name, old.name);
      } else {
        if (get('SELECT id FROM penalty_types WHERE name = ?', name)) throw bad(`"${name}" already exists`);
        insert('penalty_types', f);
      }
    }
  });
}

function deleteType(id) {
  const t = get('SELECT * FROM penalty_types WHERE id = ?', Number(id));
  if (!t) throw bad('Unknown infraction');
  run('DELETE FROM penalty_types WHERE id = ?', t.id);   // past games keep the name they were called with
}

// What the scorekeeper console needs
function forConsole() {
  return {
    classes: classes().map(c => ({ id: c.id, name: c.name, minutes: c.minutes, pp: !!c.power_play, active: !!c.active })),
    // how often each infraction has been called: the console shows the most used ones as buttons
    types: (u => types({ activeOnly: true }).map(t => ({ name: t.name, class_id: t.class_id, uses: u.byName.get(t.name.toLowerCase()) || 0 })))(usage()),
  };
}

module.exports = {
  DEFAULT_CLASSES, DEFAULT_TYPES, ensureDefaults, backfill, classes, types, getClass, typeByName, classFor, powerPlay, needsReview,
  lengthNote, resolve, usage, saveClasses, deleteClass, saveTypes, deleteType, forConsole,
};
