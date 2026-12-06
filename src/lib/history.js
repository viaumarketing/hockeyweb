'use strict';
// Change history: who changed a score, a roster, a suspension (and the rest of the league's data),
// and when, to settle a dispute. The database records it itself: triggers on the league's tables
// pass every row a signed-in league office user adds, changes or deletes to record() below, so no
// save anywhere in the code can be missed, and a save that fails (its transaction rolled back)
// leaves no record. The triggers are TEMP ones: they belong to this server's connection only, so
// the demo simulator, the nightly jobs and someone running the sqlite3 tool on the file write no
// history: only the people signed in to the league office do.
const { AsyncLocalStorage } = require('node:async_hooks');
const { db, all, get } = require('../db');
const { DEFAULTS, getSettings } = require('./settings');
const fmt = require('./format');

// Who is saving: set for each request a league office user sends that can change something.
const als = new AsyncLocalStorage();

// What is recorded. skip: columns left out (the clock and other live state that changes every few
// seconds); only: the columns kept; marks: secret columns recorded as "changed", never their value;
// ids: what a change is filed under, to find a game's, player's or team's history; when: the rows
// that count; final: only while the game is final (a correction after the game: before it, setting
// the lineup and counting shots is routine); together: columns kept with each other when one of
// them changes (the score before and after, not just the side that scored); always: kept with
// every change, to say what changed (which goal, whose suspension) even once the row is deleted.
const TABLES = {
  games: { skip: ['updated_at', 'clock_remaining', 'clock_running', 'clock_set_at', 'period', 'intermission', 'clock_mode'], ids: { game_id: 'id', season_id: 'season_id' }, together: [['home_score', 'away_score', 'status', 'final_type'], ['date', 'time']], always: ['home_team_id', 'away_team_id', 'date'] },
  game_events: { skip: ['created_at'], ids: { game_id: 'game_id', player_id: 'player_id', team_id: 'team_id' }, together: [['period', 'elapsed']], always: ['type', 'team_id', 'period', 'elapsed', 'player_id'] },
  game_shots: { final: true, ids: { game_id: 'game_id', team_id: 'team_id' }, always: ['period'] },
  game_lineups: { final: true, ids: { game_id: 'game_id', player_id: 'player_id', team_id: 'team_id' } },
  roster: { ids: { player_id: 'player_id', team_id: 'team_id', season_id: 'season_id' } },
  players: { skip: ['created_at'], ids: { player_id: 'id' }, always: ['first_name', 'last_name'] },
  staff: { ids: { team_id: 'team_id' }, always: ['name'] },
  suspensions: { skip: ['created_at', 'created_by'], ids: { game_id: 'game_id', player_id: 'player_id', team_id: 'team_id', season_id: 'season_id' }, always: ['person_name'] },
  teams: { skip: ['created_at'], ids: { team_id: 'id' }, always: ['city', 'name'] },
  divisions: { always: ['name'] },
  seasons: { skip: ['created_at'], ids: { season_id: 'id' }, always: ['name'] },
  settings: {},
  users: { only: ['email', 'name', 'role', 'team_id', 'totp_on'], marks: { password_hash: 'password', totp_secret: 'code_app', totp_backup: 'backup_codes' }, when: R => `${R}.role != 'fan'`, always: ['name'] },
  awards: { skip: ['created_at', 'created_by'], ids: { player_id: 'player_id', team_id: 'team_id', season_id: 'season_id' }, always: ['award_type_id', 'person_name'] },
  award_types: { skip: ['created_at'], always: ['name'] },
};
// settings the site keeps for itself, not the league's choices
const QUIET_SETTINGS = ['awards_ready'];
const LONG = 2000;   // a longer value (a bio, a page of text) is kept cut short

const ident = s => `"${s}"`;
const lit = s => `'${String(s).replace(/'/g, "''")}'`;
// json_object() takes at most 127 arguments: build big rows in pieces
function jsonOf(pairs) {
  if (!pairs.length) return "json_object()";
  const parts = [];
  for (let i = 0; i < pairs.length; i += 40) parts.push(`json_object(${pairs.slice(i, i + 40).map(([k, v]) => `${lit(k)}, ${v}`).join(', ')})`);
  return parts.reduce((a, b) => `json_patch(${a}, ${b})`);
}

function triggersFor(t, spec) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  if (!cols.length) return [];
  const marks = spec.marks || {};
  const keep = cols.filter(c => c !== 'id' && !(c in marks) && (spec.only ? spec.only.includes(c) : !(spec.skip || []).includes(c)));   // the id is row_id
  const fks = db.prepare(`PRAGMA foreign_key_list(${t})`).all();
  const parentOf = c => fks.find(f => f.from === c);
  const exists = (f, R) => `EXISTS (SELECT 1 FROM main.${ident(f.table)} WHERE ${ident(f.to || 'id')} = ${R}.${ident(f.from)})`;
  const ids = R => ['game_id', 'player_id', 'team_id', 'season_id'].map(k => (spec.ids && spec.ids[k] ? `${R}.${ident(spec.ids[k])}` : 'NULL')).join(', ');
  const rowId = R => (cols.includes('id') ? `${R}.id` : 'NULL');
  const row = R => (t === 'settings' ? `json_object(${R}.key, ${R}.value)` : jsonOf(keep.map(c => [c, `${R}.${ident(c)}`])));
  const log = (op, R, oldJ, newJ) => `SELECT hw_record(${lit(t)}, ${lit(op)}, ${rowId(R)}, ${ids(R)}, ${oldJ}, ${newJ});`;
  // upd: a change counts when the row counted before or after it (an account made a fan's, or no longer one)
  const when = (R, upd) => {
    const w = ['hw_on()'];
    if (spec.when) w.push(upd ? `(${spec.when('OLD')} OR ${spec.when('NEW')})` : spec.when(R));
    if (spec.final) w.push(`(SELECT status FROM main.games WHERE id = ${R}.game_id) = 'final'`);
    if (t === 'settings') w.push(`${R}.key NOT IN (${QUIET_SETTINGS.map(lit).join(', ')})`);
    return w;
  };
  // A row deleted because the row it belongs to was (a game's goals when the game is deleted) isn't
  // a change of its own: the deleted game is the change.
  const direct = fks.filter(f => f.on_delete === 'CASCADE').map(f => `(OLD.${ident(f.from)} IS NULL OR ${exists(f, 'OLD')})`);
  // The same for a link emptied because what it pointed to was deleted (a goal's scorer when the
  // player is deleted).
  const changed = c => {
    const f = parentOf(c);
    const base = `OLD.${ident(c)} IS NOT NEW.${ident(c)}`;
    return f && f.on_delete === 'SET NULL' ? `(${base} AND (NEW.${ident(c)} IS NOT NULL OR ${exists(f, 'OLD')}))` : base;
  };
  const upd = t === 'settings' ? ['OLD.value IS NOT NEW.value'] : [...keep.map(changed), ...Object.keys(marks).map(c => `OLD.${ident(c)} IS NOT NEW.${ident(c)}`)];
  const markPairs = which => Object.entries(marks).map(([c, as]) => [as, which === 'old' ? 'NULL' : `CASE WHEN OLD.${ident(c)} IS NOT NEW.${ident(c)} THEN 'changed' END`]);
  const oldU = t === 'settings' ? row('OLD') : jsonOf([...keep.map(c => [c, `OLD.${ident(c)}`]), ...markPairs('old')]);
  const newU = t === 'settings' ? row('NEW') : jsonOf([...keep.map(c => [c, `NEW.${ident(c)}`]), ...markPairs('new')]);
  return [
    `CREATE TEMP TRIGGER hw_${t}_add AFTER INSERT ON main.${t} WHEN ${when('NEW').join(' AND ')} BEGIN ${log('add', 'NEW', 'NULL', row('NEW'))} END`,
    `CREATE TEMP TRIGGER hw_${t}_change AFTER UPDATE ON main.${t} WHEN ${when('NEW', true).join(' AND ')} AND (${upd.join(' OR ')}) BEGIN ${log('change', 'NEW', oldU, newU)} END`,
    `CREATE TEMP TRIGGER hw_${t}_delete AFTER DELETE ON main.${t} WHEN ${[...when('OLD'), ...direct].join(' AND ')} BEGIN ${log('delete', 'OLD', row('OLD'), 'NULL')} END`,
  ];
}

const insertChange = db.prepare(`INSERT INTO changes (at, grp, user_id, who, role, via, tbl, op, row_id, game_id, player_id, team_id, season_id, old, new)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
const setGroup = db.prepare('UPDATE changes SET grp = ? WHERE id = ?');
const cut = o => {
  if (!o) return null;
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && v.length > LONG) o[k] = v.slice(0, LONG) + '…';
  return JSON.stringify(o);
};

// Called by the triggers, inside the statement that made the change.
function record(tbl, op, rowId, gameId, playerId, teamId, seasonId, oldJson, newJson) {
  const c = als.getStore();
  if (!c) return null;
  let o = oldJson == null ? null : JSON.parse(oldJson);
  const n = newJson == null ? null : JSON.parse(newJson);
  // a setting saved for the first time changes it from its default
  if (tbl === 'settings' && op === 'add') {
    const [k] = Object.keys(n);
    if (!(k in DEFAULTS)) return null;
    op = 'change';
    o = { [k]: DEFAULTS[k] };
  }
  if (op === 'change') {
    const keep = new Set(Object.keys(n).filter(k => o[k] !== n[k]));
    if (!keep.size) return null;
    for (const set of TABLES[tbl].together || []) if (set.some(k => keep.has(k))) for (const k of set) keep.add(k);
    for (const k of TABLES[tbl].always || []) keep.add(k);
    for (const k of Object.keys(n)) if (!keep.has(k)) { delete o[k]; delete n[k]; }
  }
  const r = insertChange.run(c.at || Date.now(), c.grp || null, c.uid || null, c.who || null, c.role || null, c.via || null, tbl, op, rowId, gameId, playerId, teamId, seasonId, cut(o), cut(n));
  if (!c.grp) { c.grp = Number(r.lastInsertRowid); setGroup.run(c.grp, c.grp); }
  return null;
}

function install() {
  db.function('hw_on', () => (als.getStore() ? 1 : 0));
  db.function('hw_record', record);
  for (const [t, spec] of Object.entries(TABLES)) {
    for (const op of ['add', 'change', 'delete']) db.exec(`DROP TRIGGER IF EXISTS temp.hw_${t}_${op}`);
    for (const sql of triggersFor(t, spec)) db.exec(sql);
  }
}
install();

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const isStaffUser = u => !!u && ['admin', 'team', 'scorekeeper'].includes(u.role);
const by = (u, via, at) => ({ uid: u.id || null, who: u.name || u.email || null, role: u.role || null, via: via ? String(via).slice(0, 160) : null, at: at || null });

// Middleware, after the signed-in user is known: what a league office user's request saves is theirs.
function track(req, res, next) {
  if (!isStaffUser(req.user) || SAFE.has(req.method)) return next();
  als.run(by(req.user, `${req.method} ${req.originalUrl.split('?')[0]}`), next);
}
// Run fn as someone: a change made outside a request (a script), or for the demo's history.
// at: when it happened, for a change written afterwards.
function as(user, fn, { via = null, at = null } = {}) {
  return als.run(by(user, via, at), fn);
}
// A callback that runs later, from something that doesn't carry the request along (an upload
// finishing on the request stream's own events): keep it the request's.
const bind = fn => AsyncLocalStorage.bind(fn);
const recording = () => !!als.getStore();
// Run fn as no one: writes that aren't anyone's change (a sign-in using up a backup code)
const outside = fn => als.exit(fn);


// ---- Reading it back: each save, newest first, in sentences ----

const AREAS = {
  games: { name: 'Games and scores', tables: ['games', 'game_events', 'game_shots', 'game_lineups'] },
  rosters: { name: 'Rosters and players', tables: ['roster', 'players', 'staff'] },
  suspensions: { name: 'Suspensions', tables: ['suspensions'] },
  league: { name: 'Teams, seasons and divisions', tables: ['teams', 'seasons', 'divisions'] },
  awards: { name: 'Awards', tables: ['awards', 'award_types'] },
  settings: { name: 'Settings', tables: ['settings'] },
  accounts: { name: 'Office accounts', tables: ['users'] },
};
const ROLES = { admin: 'League office', team: 'Team manager', scorekeeper: 'Scorekeeper' };

// A page of saves (25), newest first, each with the changes it made that match the filters.
// f: { area, user, game, player, team, suspension, from, to (ms), before (from the last page's next) }
function list(f = {}, limit = 25) {
  const where = [], p = [];
  const area = AREAS[f.area];
  if (area) { where.push(`tbl IN (${area.tables.map(() => '?').join(', ')})`); p.push(...area.tables); }
  for (const [k, col] of [['user', 'user_id'], ['game', 'game_id'], ['player', 'player_id'], ['team', 'team_id']]) {
    if (f[k]) { where.push(`${col} = ?`); p.push(Number(f[k])); }
  }
  if (f.suspension) { where.push("tbl = 'suspensions' AND row_id = ?"); p.push(Number(f.suspension)); }
  if (f.from) { where.push('at >= ?'); p.push(Number(f.from)); }
  if (f.to) { where.push('at < ?'); p.push(Number(f.to)); }
  const w = where.map(x => ' AND ' + x).join('');
  const grps = all(`SELECT grp FROM changes WHERE grp < ?${w} GROUP BY grp ORDER BY grp DESC LIMIT ?`, Number(f.before) || Number.MAX_SAFE_INTEGER, ...p, limit + 1).map(r => r.grp);
  const more = grps.length > limit;
  if (more) grps.pop();
  if (!grps.length) return { saves: [], next: null };
  const rows = all(`SELECT * FROM changes WHERE grp IN (${grps.map(() => '?').join(', ')})${w} ORDER BY id`, ...grps, ...p);
  return { saves: describe(rows), next: more ? grps[grps.length - 1] : null };
}
// the people who have changed something, for the filter
const people = () => all('SELECT user_id AS id, MAX(who) AS name, MAX(role) AS role FROM changes WHERE user_id IS NOT NULL GROUP BY user_id ORDER BY name COLLATE NOCASE');

// what an id column names
const REF = {
  player_id: 'players', assist1_id: 'players', assist2_id: 'players', served_by_id: 'players', star1_id: 'players', star2_id: 'players', star3_id: 'players',
  team_id: 'teams', home_team_id: 'teams', away_team_id: 'teams', so_winner_team_id: 'teams',
  game_id: 'games', season_id: 'seasons', award_type_id: 'award_types', division_id: 'divisions', penalty_class_id: 'penalty_classes',
  camera_id: 'cameras', official_by: 'users', staff_id: 'staff', series_id: 'playoff_series',
};
const LABELS = {
  games: { season_id: 'Season', game_type: 'Type', game_number: 'Game number', series_label: 'Series', home_team_id: 'Home team', away_team_id: 'Visiting team', venue: 'Rink', home_score: 'Home score', away_score: 'Visiting score', final_type: 'Ended in', so_winner_team_id: 'Shootout winner', star1_id: 'First star', star2_id: 'Second star', star3_id: 'Third star', series_id: 'Playoff series', auto_cancelled: 'Not needed', stream_url: 'Stream link', camera_id: 'Camera', free_video: 'Free to watch', official_at: 'Made official', official_by: 'Made official by' },
  game_events: { team_id: 'Team', elapsed: 'Time', player_id: 'Player', assist1_id: 'First assist', assist2_id: 'Second assist', pim: 'Penalty minutes', penalty_class_id: 'Penalty type', served_by_id: 'Served by' },
  roster: { letter: 'Captain letter', team_id: 'Team', season_id: 'Season' },
  players: { first_name: 'First name', last_name: 'Last name', photo_url: 'Photo', birthdate: 'Birth date' },
  suspensions: { games: 'Games', kind: 'Length', start_date: 'Starts', end_date: 'Ends', served_adjust: 'Games served elsewhere', ended_at: 'Ended', end_note: 'Why it ended', public: 'Shown on the website', notes: 'Office notes', person_name: 'Name', person_role: 'Role', team_id: 'Team', game_id: 'Game', event_id: 'Penalty' },
  teams: { city: 'City', abbr: 'Short name', division_id: 'Division', primary_color: 'Main color', secondary_color: 'Second color', logo_url: 'Logo', arena_address: 'Rink address', tickets_url: 'Tickets link', tickets_info: 'Tickets', about: 'About', custom_domain: 'Own web address', stream_url: 'Stream link', camera_id: 'Camera', active: 'Plays this season' },
  seasons: { start_date: 'Starts', end_date: 'Ends', is_current: 'Current season', games_per_team: 'Games per team' },
  divisions: { sort_order: 'Order' },
  staff: { sort_order: 'Order', team_id: 'Team' },
  users: { team_id: 'Team', totp_on: 'Two-step sign-in', password: 'Password', code_app: 'Code app', backup_codes: 'Backup codes' },
  awards: { award_type_id: 'Award', person_name: 'Name', team_id: 'Team', player_id: 'Player', season_id: 'Season' },
  award_types: { auto: 'Decided by', winner: 'Given to', sort_order: 'Order', active: 'Given' },
  settings: { league_name: 'League name', league_short: 'Short name', logo_url: 'League logo', primary_color: 'Main color', accent_color: 'Accent color', points_win: 'Points for a win', points_otl: 'Points for an overtime loss', points_sol: 'Points for a shootout loss', points_tie: 'Points for a tie', tiebreakers: 'Tiebreakers', playoff_format: 'Playoff format', clinch_marks: 'Clinched and eliminated marks', schedule_matchups: 'Matchup rules', period_minutes: 'Period length (minutes)', ot_minutes: 'Overtime length (minutes)', playoff_ot_minutes: 'Playoff overtime length (minutes)', site_url: 'Site address', base_domain: 'Team site domain', ap_game_limit: 'Affiliate player game limit', review_pim: 'Penalty minutes that need a review', video_access: 'Who can watch video', pass_game: 'Game pass price (cents)', pass_month: 'Month pass price (cents)', pass_season: 'Season pass price (cents)', recaps: 'Game recaps', recap_writer: 'Recaps written by', history_complete: 'The site has every game', alerts_on: 'Fan alerts', alerts_gameday_hour: 'Game-day email hour', totp_required: 'Two-step sign-in required', waivers_on: 'Waivers', waiver_places: 'Waivers: where players are from', waiver_age_min: 'Waivers: youngest age', waiver_age_max: 'Waivers: oldest age', waiver_age_on: 'Waivers: age counted', waiver_days: 'Business days on waivers', waiver_hour: 'Waiver claims close at (hour)', waiver_order: 'Waiver order', waiver_holidays: 'Holidays (not business days)', digest_on: 'Daily report to team managers', digest_hour: 'Daily report hour', digest_admins: 'Daily report to league admins' },
};
// settings shown without their value (long rules kept as data)
const VALUELESS = new Set(['playoff_format', 'schedule_matchups', 'about']);
const BOOLS = new Set(['is_current', 'active', 'public', 'free_video', 'auto_cancelled', 'clinch_marks', 'history_complete', 'alerts_on', 'waivers_on', 'digest_on', 'digest_admins']);
const WORDS = {
  status: { scheduled: 'scheduled', live: 'being played', final: 'final', postponed: 'postponed', cancelled: 'cancelled', active: 'in effect', lifted: 'lifted', rescinded: 'rescinded', injured: 'injured', released: 'released', suspended: 'suspended', AP: 'affiliate player' },
  final_type: { REG: 'regulation', OT: 'overtime', SO: 'a shootout' },
  strength: { EV: 'even strength', PP: 'power play', SH: 'short-handed', EN: 'empty net', PS: 'penalty shot' },
  kind: { games: 'a number of games', date: 'until a date', indefinite: 'indefinite' },
  game_type: { regular: 'regular season', playoff: 'playoffs', exhibition: 'exhibition' },
  role: { admin: 'league office', team: 'team manager', scorekeeper: 'scorekeeper', fan: 'fan' },
  totp_required: { '': 'each person chooses', admin: 'league admins must use it', all: 'every office account must use it' },
  waiver_order: { standings: 'the team lowest in the standings first', first: 'the first claim made first' },
  waiver_age_on: { season: 'the age turned in the year the season starts', today: 'the age on the day of the release' },
};
const short = (v, n = 90) => (String(v).length > n ? String(v).slice(0, n - 1).trimEnd() + '…' : String(v));
const humanize = c => c.replace(/_id$/, '').replace(/_/g, ' ').replace(/^./, x => x.toUpperCase());
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const listOf = a => (a.length < 3 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

// Names for the ids the rows mention, looked up once for the whole page: what they're called now,
// or what the history itself says for something deleted since.
function namesFor(rows) {
  const want = {};
  const add = (t, id) => { if (id != null && id !== '') (want[t] = want[t] || new Set()).add(Number(id)); };
  const cur = {};
  for (const r of rows) {
    if (r.row_id != null && TABLES[r.tbl] && r.tbl !== 'settings') add(r.tbl, r.row_id);
    add('games', r.game_id); add('players', r.player_id); add('teams', r.team_id); add('seasons', r.season_id);
  }
  // the rows as they are now (for a change: what it was about)
  for (const t of Object.keys(want)) {
    const ids = [...want[t]];
    cur[t] = new Map(ids.length ? all(`SELECT * FROM ${t} WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids).map(x => [x.id, x]) : []);
  }
  for (const r of rows) {
    for (const j of [r.old, r.new]) if (j) for (const [k, v] of Object.entries(JSON.parse(j))) if (REF[k]) add(REF[k], v);
    const c = cur[r.tbl] && cur[r.tbl].get(r.row_id);
    if (c) for (const k of Object.keys(c)) if (REF[k]) add(REF[k], c[k]);
  }
  const fetch = (t, cols) => {
    const ids = [...(want[t] || [])];
    return new Map(ids.length ? all(`SELECT id, ${cols} FROM ${t} WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids).map(x => [x.id, x]) : []);
  };
  const games = fetch('games', 'date, time, home_team_id, away_team_id, game_type');
  for (const g of games.values()) { add('teams', g.home_team_id); add('teams', g.away_team_id); }
  const N = {
    cur, games,
    players: fetch('players', 'first_name, last_name'), teams: fetch('teams', 'city, name, abbr'), seasons: fetch('seasons', 'name'),
    award_types: fetch('award_types', 'name'), divisions: fetch('divisions', 'name'), penalty_classes: fetch('penalty_classes', 'name'),
    cameras: fetch('cameras', 'name'), users: fetch('users', 'name, email'), staff: fetch('staff', 'name'), playoff_series: fetch('playoff_series', 'round_name, round'),
  };
  N.player = id => { const x = N.players.get(Number(id)); return x ? `${x.first_name} ${x.last_name}`.trim() : 'a player since deleted'; };
  N.team = id => { const x = N.teams.get(Number(id)); return x ? `${x.city} ${x.name}`.trim() : 'a team since deleted'; };
  N.abbr = id => { const x = N.teams.get(Number(id)); return x ? x.abbr || x.name : '?'; };
  // "TOR at MTL, Sat, Dec 5": from the game now, or from what the history kept of a deleted one
  // row: what the history kept (a deleted game), or with first, the game as it was before a change
  N.game = (id, row, first) => {
    const g = (first && row && row.home_team_id ? row : null) || N.games.get(Number(id)) || row;
    if (!g || !g.home_team_id) return 'a game since deleted';
    return `${N.matchup(g)}, ${fmt.fmtDate(g.date)}`;
  };
  N.matchup = g => `${N.abbr(g.away_team_id)} at ${N.abbr(g.home_team_id)}`;
  N.name = (t, id) => {
    if (t === 'players') return N.player(id);
    if (t === 'teams') return N.team(id);
    if (t === 'games') return N.game(id);
    const x = N[t] && N[t].get(Number(id));
    if (!x) return 'one since deleted';
    return t === 'users' ? x.name || x.email : t === 'playoff_series' ? x.round_name || `Round ${x.round}` : x.name;
  };
  return N;
}

// A value as words: "Jordan Smith", "Sat, Dec 5", "power play", "yes"
function val(tbl, col, v, N, tz) {
  if (col === 'password' || col === 'code_app') return v ? 'changed' : null;
  if (col === 'backup_codes') return v ? 'new ones made' : null;
  if (tbl === 'settings' && col === 'totp_required') return WORDS.totp_required[v || ''] || short(v);
  if (v == null || v === '') return 'none';
  if (REF[col]) return N.name(REF[col], v);
  if (col === 'totp_on') return Number(v) ? 'on' : 'off';
  if (BOOLS.has(col) || (tbl === 'settings' && /^[01]$/.test(String(v)) && BOOLS.has(col))) return Number(v) ? 'yes' : 'no';
  if (/(^|_)date$|^birthdate$/.test(col)) return fmt.fmtDate(v, 'medium');
  if (col === 'time') return fmt.fmtTime(v);
  if (col === 'elapsed') return fmt.mmss(v);
  if (col === 'period') return fmt.periodLabel(v);
  if (col === 'official_at' || col === 'ended_at') return fmt.fmtStamp(v, tz);
  if (col === 'photo_url' || col === 'logo_url') return 'a new picture';
  if (col === 'position') return fmt.posName(v);
  if (col === 'event_id') return 'a penalty in the game';
  if (WORDS[col] && WORDS[col][v]) return WORDS[col][v];
  return short(v);
}
const label = (tbl, col) => (LABELS[tbl] && LABELS[tbl][col]) || humanize(col);
// "Number: 12 → 15" for each changed column, in the order the table has them
function details(r, o, n, N, tz, leave = []) {
  const out = [];
  for (const k of Object.keys(n || o || {})) {
    if (leave.includes(k) || (r.op === 'change' && o[k] === n[k])) continue;
    if (r.tbl === 'settings' && VALUELESS.has(k)) { out.push({ label: label(r.tbl, k), to: 'changed' }); continue; }
    const from = o ? val(r.tbl, k, o[k], N, tz) : null, to = n ? val(r.tbl, k, n[k], N, tz) : null;
    if (r.op === 'add' && (to === 'none' || to == null)) continue;
    out.push(n ? { label: label(r.tbl, k), from: r.op === 'change' ? from : null, to } : { label: label(r.tbl, k), from, to: null });
  }
  return out;
}
const score = x => `${x.away_score ?? 0}–${x.home_score ?? 0}`;
// "a goal by Jordan Smith (TOR, 2nd 5:32, power play)"
function eventText(e, N) {
  const when = e.period ? `${fmt.periodLabel(e.period)} ${fmt.mmss(e.elapsed)}` : '';
  const team = e.team_id ? N.abbr(e.team_id) : '';
  const where = [team, when].filter(Boolean).join(', ');
  if (e.type === 'goal') {
    const helpers = [e.assist1_id, e.assist2_id].filter(Boolean).map(N.player);
    const extra = e.strength && e.strength !== 'EV' ? `, ${WORDS.strength[e.strength] || e.strength}` : '';
    return `a goal ${e.player_id ? 'by ' + N.player(e.player_id) : '(no scorer)'}${helpers.length ? ' from ' + listOf(helpers) : ''} (${where}${extra})`;
  }
  if (e.type === 'penalty') {
    const what = [e.infraction, e.pim ? `${e.pim} min` : ''].filter(Boolean).join(', ');
    return `a penalty ${e.player_id ? 'to ' + N.player(e.player_id) : '(team penalty)'} (${where}${what ? ': ' + what : ''})`;
  }
  return `a goalie change: ${e.player_id ? `${N.player(e.player_id)} in goal for ${team}` : `${team} pulled their goalie`} (${when})`;
}
// "the 2nd period", "overtime", "the second overtime"
const periodWords = p => (p <= 3 ? `the ${fmt.periodLabel(p)} period` : p === 4 ? 'overtime' : `overtime ${p - 3}`);

// One line for one changed row: { text, details, link, game }
function lineFor(r, N, tz) {
  const o = r.old ? JSON.parse(r.old) : null, n = r.new ? JSON.parse(r.new) : null;
  const cur = (N.cur[r.tbl] && N.cur[r.tbl].get(r.row_id)) || null;
  // the row as it was before (a change: what it was about), or as it was added
  const ids = Object.fromEntries(Object.entries({ game_id: r.game_id, player_id: r.player_id, team_id: r.team_id, season_id: r.season_id }).filter(([, v]) => v != null));
  const was = { ...ids, ...(cur || {}), ...(n && r.op === 'add' ? n : {}), ...(o || {}) };
  const changed = k => !!n && !!o && k in n && n[k] !== o[k];
  const L = { text: '', details: [], link: null, game: r.game_id || null, tbl: r.tbl, op: r.op };
  const verb = { add: 'Added', change: 'Changed', delete: 'Deleted' }[r.op];
  switch (r.tbl) {
    case 'games': {
      if (cur) L.link = `/admin/games/${r.row_id}`;
      const g = N.game(r.row_id, was, r.op !== 'add');   // a change: named as it was (where and when it was before)
      if (r.op !== 'change') { L.text = `${verb} the game ${g}`; L.details = r.op === 'add' ? details(r, null, n, N, tz, ['season_id', 'home_team_id', 'away_team_id', 'date', 'status', 'home_score', 'away_score']) : []; break; }
      const leave = ['status', 'home_score', 'away_score', 'final_type'];
      const scoreNow = `${score(n)}${n.final_type && n.final_type !== 'REG' ? ` in ${WORDS.final_type[n.final_type] || n.final_type}` : ''}`;
      if (changed('status') && n.status === 'final') L.text = `Made ${g} final: ${scoreNow}`;
      else if (changed('status') && o.status === 'final') L.text = `Reopened ${g} (it is ${val('games', 'status', n.status)} again)`;
      else if (changed('status') && n.status === 'live') L.text = `Started ${g}`;
      else if (changed('status')) L.text = `Marked ${g} ${val('games', 'status', n.status)}`;
      else if (changed('date') || changed('time')) {
        L.text = o.date === n.date ? `Moved ${N.matchup(was)} on ${fmt.fmtDate(n.date, 'medium')} from ${fmt.fmtTime(o.time)} to ${fmt.fmtTime(n.time)}`
          : `Moved ${N.matchup(was)} from ${fmt.fmtDate(o.date, 'medium')}, ${fmt.fmtTime(o.time)} to ${fmt.fmtDate(n.date, 'medium')}, ${fmt.fmtTime(n.time)}`;
        leave.push('date', 'time');
      } else if (changed('official_at')) { L.text = n.official_at ? `Made the result of ${g} official` : `The result of ${g} stopped being official (it changed)`; leave.push('official_at', 'official_by'); }
      else if (changed('home_score') || changed('away_score')) L.text = `Changed the score of ${g}`;
      else if (changed('final_type')) { L.text = `Changed how ${g} ended`; leave.splice(leave.indexOf('final_type'), 1); }
      else L.text = `Changed ${g}`;
      // a score that changed while the game wasn't being finished or reopened
      if ((changed('home_score') || changed('away_score')) && !(changed('status') && (n.status === 'final' || o.status === 'final'))) L.details.push({ label: 'Score', from: score(o), to: score(n) });
      if (changed('status') && o.status === 'final' && (changed('home_score') || changed('away_score'))) L.details.push({ label: 'Score', from: score(o), to: score(n) });
      L.details.push(...details(r, o, n, N, tz, leave));
      break;
    }
    case 'game_events': {
      const g = N.game(was.game_id);
      if (N.games.has(Number(was.game_id))) L.link = `/admin/games/${was.game_id}`;
      L.text = `${verb} ${eventText(was, N)} in ${g}`;
      if (r.op === 'change') {
        L.details = details(r, o, n, N, tz, ['period', 'elapsed']);
        if (changed('period') || changed('elapsed')) L.details.push({ label: 'Time', from: `${fmt.periodLabel(o.period)} ${fmt.mmss(o.elapsed)}`, to: `${fmt.periodLabel(n.period)} ${fmt.mmss(n.elapsed)}` });
      }
      break;
    }
    case 'game_shots': {
      const g = N.game(was.game_id);
      const what = `${N.abbr(was.team_id)}'s shots in ${periodWords(was.period)} of ${g}`;
      L.link = N.games.has(Number(was.game_id)) ? `/admin/games/${was.game_id}` : null;
      L.text = r.op === 'change' ? `Changed ${what}: ${o.shots} → ${n.shots}` : r.op === 'add' ? `Entered ${what}: ${n.shots}` : `Cleared ${what}`;
      break;
    }
    case 'game_lineups':   // put together with the others of the same save below
      L.player = N.player(was.player_id); L.team = was.team_id; L.gameText = N.game(was.game_id);
      L.link = N.games.has(Number(was.game_id)) ? `/admin/games/${was.game_id}` : null;
      break;
    case 'roster': {
      const p = N.player(r.player_id), t = N.team(r.team_id), season = N.name('seasons', r.season_id);
      if (N.players.has(Number(r.player_id))) L.link = `/admin/players/${r.player_id}`;
      if (r.op === 'add') { L.text = `Added ${p} to the ${t} roster (${season})`; L.details = details(r, null, n, N, tz, ['season_id', 'team_id', 'player_id']); }
      else if (r.op === 'delete') L.text = `Took ${p} off the ${t} roster (${season})`;
      else { L.text = `Changed ${p} on the ${t} roster`; L.details = details(r, o, n, N, tz); }
      break;
    }
    case 'players': {
      const p = r.op === 'change' ? N.player(r.row_id) : `${was.first_name || ''} ${was.last_name || ''}`.trim();
      if (cur) L.link = `/admin/players/${r.row_id}`;
      L.text = r.op === 'add' ? `Added the player ${p}` : r.op === 'delete' ? `Deleted the player ${p}` : `Changed ${p}'s profile`;
      if (r.op === 'change') L.details = details(r, o, n, N, tz);
      else if (r.op === 'add') L.details = details(r, null, n, N, tz, ['first_name', 'last_name', 'bio']);
      break;
    }
    case 'staff': {
      const who = was.name || 'someone', t = N.team(was.team_id);
      L.text = r.op === 'add' ? `Added ${who}${was.role ? ` (${was.role})` : ''} to the ${t} staff` : r.op === 'delete' ? `Took ${who} off the ${t} staff` : `Changed ${who} on the ${t} staff`;
      if (r.op === 'change') L.details = details(r, o, n, N, tz);
      break;
    }
    case 'suspensions': {
      const who = was.person_name || (was.player_id ? N.player(was.player_id) : 'someone');
      if (cur) L.link = `/admin/suspensions/${r.row_id}`;
      const length = was.kind === 'date' ? `until ${fmt.fmtDate(was.end_date, 'medium')}` : was.kind === 'indefinite' ? 'indefinitely' : plural(Number(was.games) || 0, 'game');
      if (r.op === 'add') { L.text = `Suspended ${who} (${N.team(was.team_id)}) ${was.kind === 'games' || !was.kind ? 'for ' : ''}${length}${was.infraction ? ': ' + was.infraction : ''}`; L.details = details(r, null, n, N, tz).filter(d => ['Starts', 'Game'].includes(d.label)); }
      else if (r.op === 'delete') L.text = `Deleted ${who}'s suspension (${was.kind === 'games' || !was.kind ? '' : 'suspended '}${length}${was.infraction ? ', ' + was.infraction : ''})`;
      else if (changed('status') && (n.status === 'lifted' || n.status === 'rescinded')) { L.text = `${n.status === 'lifted' ? 'Lifted' : 'Rescinded'} ${who}'s suspension`; L.details = details(r, o, n, N, tz, ['status', 'ended_at']); }
      else if (changed('status') && n.status === 'active') { L.text = `Put ${who}'s suspension back in effect`; L.details = details(r, o, n, N, tz, ['status', 'ended_at', 'end_note']); }
      else { L.text = `Changed ${who}'s suspension`; L.details = details(r, o, n, N, tz); }
      break;
    }
    case 'users': {
      const who = r.op === 'change' ? (r.row_id === r.user_id ? null : N.name('users', r.row_id)) : was.name || was.email;
      if (r.op === 'add') L.text = `Added the office account ${who} (${val('users', 'role', was.role)})`;
      else if (r.op === 'delete') L.text = `Deleted the office account of ${who}`;
      else {
        const ch = Object.keys(n).filter(changed), only = (...k) => ch.every(x => k.includes(x));
        const whose = who ? `${who}'s` : 'their own';
        let leave = [];
        if (ch.includes('totp_on')) { L.text = `${n.totp_on ? 'Turned on' : 'Turned off'} two-step sign-in for ${who || 'their own account'}`; leave = ['totp_on', 'code_app', 'backup_codes']; }
        else if (only('password')) { L.text = `Changed ${whose} password`; leave = ['password']; }
        else if (only('backup_codes')) { L.text = `Made new backup codes for ${who || 'their own account'}`; leave = ['backup_codes']; }
        else if (only('code_app', 'backup_codes')) { L.text = `Moved ${whose} two-step sign-in to a new phone`; leave = ['code_app', 'backup_codes']; }
        else L.text = `Changed ${whose} office account`;
        L.details = details(r, o, n, N, tz, leave);
      }
      break;
    }
    case 'awards': {
      const winner = was.player_id ? N.player(was.player_id) : was.person_name || (was.team_id ? N.team(was.team_id) : 'someone');
      const award = N.name('award_types', was.award_type_id), season = N.name('seasons', was.season_id);
      L.text = r.op === 'add' ? `Named ${winner} the winner of the ${award} (${season})` : r.op === 'delete' ? `Took ${winner} off the winners of the ${award} (${season})` : `Changed a winner of the ${award} (${season})`;
      if (r.op === 'change') L.details = details(r, o, n, N, tz);
      break;
    }
    case 'settings':
      L.text = 'Changed the settings';
      L.details = details(r, o, n, N, tz);
      break;
    default: {
      const noun = { teams: 'team', seasons: 'season', divisions: 'division', award_types: 'award' }[r.tbl] || r.tbl;
      const name = r.tbl === 'teams' ? `${was.city || ''} ${was.name || ''}`.trim() : was.name || '';
      if (r.tbl === 'teams' && cur) L.link = `/admin/teams/${r.row_id}`;
      L.text = `${verb} the ${noun} ${name}`.trim();
      L.details = r.op === 'change' ? details(r, o, n, N, tz) : [];
    }
  }
  return L;
}

// The lines of one save: a goal and the score it changed are one line; the settings saved
// together, and the players added to or taken out of a lineup, are one line each.
function linesFor(rows, N, tz) {
  const out = [];
  for (const r of rows) {
    const L = lineFor(r, N, tz);
    if (r.tbl === 'settings') {
      const prev = out.find(x => x.tbl === 'settings');
      if (prev) { prev.details.push(...L.details); continue; }
    }
    if (r.tbl === 'game_lineups') {
      const prev = out.find(x => x.tbl === 'game_lineups' && x.op === r.op && x.game === L.game && x.team === L.team);
      if (prev) { prev.players.push(L.player); continue; }
      L.players = [L.player];
    }
    out.push(L);
  }
  for (const L of out) {
    if (L.tbl !== 'game_lineups') continue;
    L.text = L.op === 'add' ? `Added ${listOf(L.players)} to the ${N.abbr(L.team)} lineup for ${L.gameText}` : `Took ${listOf(L.players)} out of the ${N.abbr(L.team)} lineup for ${L.gameText}`;
  }
  // the score a goal changed shows with the goal
  return out.filter(L => {
    if (L.tbl !== 'games' || L.op !== 'change' || L.details.length !== 1 || L.details[0].label !== 'Score') return true;
    const ev = out.find(x => x.tbl === 'game_events' && x.game === L.game);
    if (!ev) return true;
    ev.details.push(L.details[0]);
    return false;
  });
}

function describe(rows) {
  const tz = getSettings().timezone;
  const N = namesFor(rows);
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.grp)) groups.set(r.grp, []);
    groups.get(r.grp).push(r);
  }
  return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([grp, rs]) => ({
    grp, at: rs[0].at, when: fmt.fmtStamp(rs[0].at, tz), who: rs[0].who || 'Someone', role: ROLES[rs[0].role] || rs[0].role || '',
    user_id: rs[0].user_id, where: whereFrom(rs[0].via), lines: linesFor(rs, N, tz),
  }));
}
// where the change was made, in words, when the page says more than the change does
function whereFrom(via) {
  const p = String(via || '').replace(/^[A-Z]+ /, '');
  if (/^\/admin\/api\//.test(p)) return 'the scorekeeper console';
  if (/\/import$/.test(p)) return 'a file import';
  if (/^\/(reset|account)/.test(p)) return 'a password reset';
  if (/^\/admin\/users\b/.test(p)) return 'Users & Access';
  if (/^\/admin\/account\b/.test(p)) return 'My Account';
  return '';
}

module.exports = { track, as, bind, recording, outside, TABLES, AREAS, list, people, describe };
