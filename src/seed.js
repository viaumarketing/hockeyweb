'use strict';
// Demo data seeder: builds a complete fictional league (two seasons, simulated games with
// full play-by-play, a live game in progress, news, sponsors and user accounts).
// Usage: node src/seed.js --demo | --blank | --remove-demo (the demo league off a live site, see removeDemo)

const { db, all, get, run, tx, insert } = require('./db');
const { setSettings } = require('./lib/settings');
const { hashPassword, verifyPassword } = require('./lib/auth');
const { addDays, dayOfWeek, todayISO, slugify, periodLengthSec, zonedEpoch } = require('./lib/format');
const { generate } = require('./lib/schedule');

// ---------------------------------------------------------------------------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let R = mulberry32(20261204);
const rnd = (a, b) => a + Math.floor(R() * (b - a + 1));
const pick = arr => arr[Math.floor(R() * arr.length)];
function poisson(l) { const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= R(); } while (p > L); return k - 1; }
function weighted(items, w) {
  const tot = items.reduce((s, x) => s + w(x), 0);
  let r = R() * tot;
  for (const x of items) { r -= w(x); if (r <= 0) return x; }
  return items[items.length - 1];
}

const LEAGUE = {
  league_name: 'Timberline Junior Hockey League',
  league_short: 'TJHL',
  tagline: 'Junior hockey. Big-league experience.',
  primary_color: '#0b2346',
  accent_color: '#c8102e',
  timezone: 'America/Toronto',
  contact_email: 'info@example.com',
  contact_phone: '(555) 010-2026',
  address: '100 Centre Ice Way, Suite 4, Timberline, ON',
  facebook: 'https://facebook.com/',
  instagram: 'https://instagram.com/',
  twitter: 'https://x.com/',
  youtube: 'https://youtube.com/',
  about: 'The Timberline Junior Hockey League is a twelve-team junior league developing players aged 16 to 21 on and off the ice. Our clubs play a 44-game regular season followed by a best-of-five playoff format, with the league champion advancing to regional competition.\n\nThe league is built on three pillars: **player development**, **community**, and **education**. Every member club partners with local schools and minor hockey associations, and alumni have gone on to college, university and professional hockey.',
};

const DIVISIONS = [
  { name: 'Highland Division', conference: null, sort_order: 1 },
  { name: 'Lakeshore Division', conference: null, sort_order: 2 },
];

const TEAMS = [
  ['Maple Ridge', 'Timberwolves', 'MRT', '#14532d', '#d4d4d8', 0, 'Maple Ridge Community Centre', 1987],
  ['Stonebridge', 'Stallions', 'STB', '#1e3a8a', '#fbbf24', 0, 'Stonebridge Memorial Arena', 1972],
  ['Pine Hollow', 'Lumberjacks', 'PHL', '#b91c1c', '#111827', 0, 'Pine Hollow Arena', 1979],
  ['Cedar Falls', 'Rapids', 'CFR', '#0f766e', '#e5e7eb', 0, 'Cedar Falls Sportsplex', 1995],
  ['Ironwood', 'Miners', 'IRW', '#ea580c', '#111827', 0, 'Ironwood Rec Centre', 1969],
  ['Northfield', 'Huskies', 'NFH', '#1d4ed8', '#ffffff', 0, 'Northfield Arena', 2001],
  ['Bayview', 'Mariners', 'BAY', '#0c4a6e', '#5eead4', 1, 'Bayview Harbourfront Arena', 1983],
  ['Kingsport', 'Royals', 'KGR', '#5b21b6', '#facc15', 1, 'Kingsport Civic Centre', 1966],
  ['Harbour City', 'Hurricanes', 'HCH', '#991b1b', '#cbd5e1', 1, 'Harbour City Coliseum', 1991],
  ['Lakeside', 'Lynx', 'LKS', '#0284c7', '#0f172a', 1, 'Lakeside Twin Pad', 2008],
  ['Port Haven', 'Pirates', 'PHV', '#18181b', '#eab308', 1, 'Port Haven Community Arena', 1976],
  ['Westbrook', 'Warriors', 'WBK', '#7f1d1d', '#f59e0b', 1, 'Westbrook Memorial Gardens', 1974],
];

const FIRST = ['Liam', 'Noah', 'Owen', 'Lucas', 'Ethan', 'Logan', 'Jack', 'Carter', 'Nathan', 'Mason', 'Jacob', 'Ryan', 'Dylan', 'Tyler', 'Cole', 'Brady',
  'Connor', 'Evan', 'Hunter', 'Cameron', 'Matthew', 'Samuel', 'Gavin', 'Austin', 'Blake', 'Caleb', 'Chase', 'Cody', 'Colton', 'Declan', 'Eli', 'Finn',
  'Gabriel', 'Hayden', 'Isaac', 'Jake', 'Jordan', 'Kyle', 'Landon', 'Max', 'Nolan', 'Parker', 'Quinn', 'Reid', 'Riley', 'Sawyer', 'Spencer', 'Thomas',
  'Tristan', 'Wyatt', 'Zach', 'Alex', 'Ben', 'Brett', 'Charlie', 'Derek', 'Emile', 'Felix', 'Hugo', 'Jonah', 'Kieran', 'Marc-Antoine', 'Mathis', 'Olivier',
  'Philippe', 'Rémi', 'Simon', 'Theo', 'Xavier', 'Zachary', 'Adam', 'Bryce', 'Carson', 'Drew', 'Griffin', 'Jesse', 'Luke', 'Mitchell', 'Nico', 'Shane'];
const LAST = ['MacDonald', 'Tremblay', 'Gagnon', 'Roy', 'Côté', 'Bouchard', 'Gauthier', 'Morin', 'Lavoie', 'Fortin', 'Gagné', 'Ouellet', 'Pelletier', 'Bélanger',
  'Lévesque', 'Bergeron', 'Leblanc', 'Paquette', 'Girard', 'Simard', 'Boucher', 'Caron', 'Beaulieu', 'Cloutier', 'Dubé', 'Poirier', 'Fournier', 'Lapointe',
  'Smith', 'Brown', 'Wilson', 'Campbell', 'Stewart', 'Robertson', 'Thompson', 'Anderson', 'Taylor', 'Martin', 'Clarke', 'Young', 'Walker', 'Hughes', 'Fraser',
  'Murray', 'Reid', 'Graham', 'Henderson', 'Ross', 'Morrison', 'Kennedy', 'Wallace', 'Hamilton', 'Gordon', 'McKenzie', 'McLean', 'Cameron', 'Sinclair', 'Kerr',
  'Doyle', 'Byrne', 'Sullivan', "O'Brien", 'Gallagher', 'Kelly', 'Murphy', 'Walsh', 'Ryan', 'Quinn', 'Nolan', 'Brennan', 'Fitzgerald', 'Kowalski', 'Novak',
  'Lindqvist', 'Larsen', 'Petrov', 'Schneider', 'Hoffman', 'Bauer', 'Vandermeer', 'DeVries', 'Jansen', 'Rossi', 'Bianchi', 'Marino', 'Costa', 'Ferreira',
  'Chen', 'Park', 'Nguyen', 'Singh', 'Patel', 'Ahmed', 'Hill', 'Wood', 'Baker', 'Cooper', 'Fisher', 'Hunter', 'Mills', 'Palmer', 'Russell', 'Webb'];
const TOWNS = ['Ottawa, ON', 'Kingston, ON', 'Cornwall, ON', 'Brockville, ON', 'Pembroke, ON', 'Belleville, ON', 'Peterborough, ON', 'Toronto, ON',
  'Barrie, ON', 'Sudbury, ON', 'North Bay, ON', 'Gatineau, QC', 'Montréal, QC', 'Sherbrooke, QC', 'Moncton, NB', 'Halifax, NS', 'Winnipeg, MB',
  'Smiths Falls, ON', 'Perth, ON', 'Hawkesbury, ON', 'Renfrew, ON', 'Arnprior, ON', 'Carleton Place, ON', 'Kemptville, ON', 'Gananoque, ON',
  'Napanee, ON', 'Trenton, ON', 'Orleans, ON', 'Kanata, ON', 'Nepean, ON', 'Rochester, NY', 'Watertown, NY', 'Burlington, VT'];
const INFRACTIONS = [['Tripping', 2], ['Hooking', 2], ['Slashing', 2], ['Holding', 2], ['Interference', 2], ['Roughing', 2], ['Cross-checking', 2],
  ['Holding the Stick', 2], ['Too Many Men', 2], ['Delay of Game', 2], ['Hooking', 2], ['Tripping', 2], ['High-sticking', 4], ['Boarding', 5],
  ['Fighting', 5], ['Misconduct', 10], ['Unsportsmanlike Conduct', 2], ['Elbowing', 2]];
const OFFICIALS = ['M. Leduc', 'J. Brennan', 'S. Ouimet', 'K. Patterson', 'D. Lachance', 'R. Hughes', 'P. Gingras', 'T. Morrow', 'A. Fischer', 'C. Belisle', 'B. Sauvé', 'N. Kirkland'];

// ---------------------------------------------------------------------------
// every table but the server's keys (secrets) and the penalty rules, in an order that deletes rows
// before the rows they point to
const WIPE = ['changes', 'awards', 'award_types', 'recaps', 'incident_reports', 'game_signoffs', 'game_officials', 'officials', 'roster_moves', 'push_subs', 'alerts_sent', 'passes', 'videos', 'cameras', 'user_tokens', 'user_follows', 'email_log', 'home_dates', 'playoff_series', 'playoff_teams', 'playoffs', 'penalty_reviews', 'suspension_moves', 'suspensions', 'trade_items', 'trade_teams', 'trades', 'draft_picks', 'draft_prospects', 'draft_order', 'drafts', 'waiver_claims', 'waivers', 'list_entries', 'player_lists',
  'goal_onice', 'console_requests', 'game_player_stats', 'sessions', 'users', 'sponsors', 'news', 'game_lineups', 'game_shots', 'game_events', 'games', 'staff', 'roster', 'players', 'teams', 'divisions', 'seasons', 'settings'];

function wipe() {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of WIPE) db.exec(`DELETE FROM ${t}`);
  db.exec('PRAGMA foreign_keys = ON');
}

function createUser(email, name, password, role, teamId = null) {
  return insert('users', { email, name, password_hash: hashPassword(password), role, team_id: teamId });
}

function seedBlank({ adminEmail, adminPassword } = {}) {
  const email = adminEmail || process.env.ADMIN_EMAIL || 'admin@example.com';
  const password = adminPassword || process.env.ADMIN_PASSWORD || require('crypto').randomBytes(9).toString('base64url');
  tx(() => {
    wipe();
    startLeague();
    createUser(email, 'League Admin', password, 'admin');
  });
  return { email, password };
}

// A new league: a name to change, this season and one division
function startLeague() {
  setSettings({ league_name: 'My Junior Hockey League', league_short: 'JHL' });
  const today = todayISO('America/Toronto');
  const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 8 ? 1 : 0);
  insert('seasons', { name: `${y}-${String(y + 1).slice(2)}`, start_date: `${y}-09-01`, end_date: `${y + 1}-04-30`, is_current: 1 });
  insert('divisions', { name: 'League', sort_order: 1 });
}

// The demo's scorekeeper and team manager: their passwords are in the README
const DEMO_ACCOUNTS = ['scorekeeper@example.com', 'manager@example.com'];
// what removing the demo keeps of WIPE: people's accounts, sign-ins, emailed links and phones
const KEEP_ON_REMOVE = new Set(['users', 'sessions', 'user_tokens', 'push_subs']);

// Going live: the demo league comes off a site that started with it, once. REMOVE_DEMO_DATA=1 on
// the server does it at start (server.js), and `npm run remove-demo` here. A copy of the database
// is saved first, in DATA_DIR/backups. Then everything the demo made goes: teams, players, games
// and their stats, seasons, news, sponsors, lists, trades, drafts, waivers, suspensions, officials,
// cameras and videos, passes, awards, recaps, the change history, the alerts and emails sent, and
// the league's settings (the demo's name, colours and contact details). The league starts again
// with one season and one division, as a new league does, and the demo's live games, cameras and
// free passes stop for good (settings.demoMode). The league office's accounts stay, with their
// passwords and two-step sign-in, and so do accounts people made (fans; staff the office added,
// whose team, if they had one, is gone). The demo's scorekeeper and team manager go, and the
// penalty rules stay. Returns null when the demo was removed before.
function removeDemo() {
  const { getSettings } = require('./lib/settings');
  if (getSettings().demo_removed_at) return null;
  const backup = require('./lib/backup');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const file = backup.snapshot(require('path').join(backup.DIR, `before-removing-demo-${stamp}.db`));
  const count = t => get(`SELECT COUNT(*) AS n FROM ${t}`).n;
  const removed = { teams: count('teams'), players: count('players'), games: count('games'), news: count('news'), accounts: 0 };
  let created = null;
  tx(() => {
    for (const t of WIPE) if (!KEEP_ON_REMOVE.has(t)) run(`DELETE FROM ${t}`);
    removed.accounts = Number(run(`DELETE FROM users WHERE role != 'admin' AND email IN (${DEMO_ACCOUNTS.map(() => '?').join(', ')})`, ...DEMO_ACCOUNTS).changes);
    startLeague();
    // the demo always has a league office account; should one be missing, the site gets one
    if (!get("SELECT 1 AS x FROM users WHERE role = 'admin' LIMIT 1")) {
      const email = process.env.ADMIN_EMAIL || 'admin@example.com';
      const password = process.env.ADMIN_PASSWORD || require('crypto').randomBytes(9).toString('base64url');
      const u = get('SELECT id FROM users WHERE email = ?', email);
      if (u) run("UPDATE users SET role = 'admin', team_id = NULL, password_hash = ? WHERE id = ?", hashPassword(password), u.id);
      else createUser(email, 'League Admin', password, 'admin');
      created = { email, password };
    }
    setSettings({ demo_removed_at: new Date().toISOString() });
  });
  const admins = all("SELECT password_hash FROM users WHERE role = 'admin'");
  return {
    backup: file, removed, created,
    kept: { admins: admins.length, others: get("SELECT COUNT(*) AS n FROM users WHERE role != 'admin'").n },
    // the README's demo password, still on a league office account
    demoPassword: admins.some(a => verifyPassword('admin123', a.password_hash)),
  };
}

// What removeDemo did, for the server's log: counts, and no one's address or password but a new
// league office account's
function removalLines(r) {
  if (!r) return ['The demo league was removed before: nothing to do.'];
  const { removed: x, kept: k } = r;
  const s = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  return [
    `Removed the demo league: ${s(x.teams, 'team')}, ${s(x.players, 'player')}, ${s(x.games, 'game')}, ${s(x.news, 'news story', 'news stories')} and ${s(x.accounts, 'demo account')}, with everything else it had.`,
    `Kept ${s(k.admins, 'league office account')}${k.others ? ` and ${s(k.others, 'other account')}` : ''}. A copy of the database from before is in ${require('path').relative(require('./db').DATA_DIR, r.backup)}.`,
    ...(r.created ? [`Admin login: ${r.created.email} / ${r.created.password}`] : []),
    ...(r.demoPassword ? ['A league office account still has the demo password (admin123): change it in My Account.'] : []),
  ];
}

// ---------------------------------------------------------------------------
function makeRoster(teamIdx) {
  const used = new Set();
  const num = pref => {
    for (const n of pref) if (!used.has(n)) { used.add(n); return n; }
    let n; do { n = rnd(2, 98); } while (used.has(n)); used.add(n); return n;
  };
  const players = [];
  const mk = (pos, nums) => {
    const by = rnd(2005, 2010);
    const p = {
      first_name: pick(FIRST), last_name: pick(LAST), position: pos,
      shoots: R() < 0.62 ? 'L' : 'R', birthdate: `${by}-${String(rnd(1, 12)).padStart(2, '0')}-${String(rnd(1, 28)).padStart(2, '0')}`,
      hometown: pick(TOWNS), height: `${rnd(5, 6)}'${rnd(0, 11)}"`, weight: rnd(155, 212),
      number: String(num(nums)),
      skill: pos === 'G' ? 0 : pos === 'D' ? 0.25 + R() * 0.6 : 0.35 + Math.pow(R(), 1.6) * 2.4,
      save: pos === 'G' ? 0.885 + R() * 0.035 : 0,
    };
    if (p.height.startsWith("5'") && Number(p.height.split("'")[1].replace('"', '')) < 8) p.height = `5'${rnd(8, 11)}"`;
    players.push(p);
  };
  for (let i = 0; i < 2; i++) mk('G', [1, 30, 31, 35, 33, 29]);
  for (let i = 0; i < 7; i++) mk('D', [2, 3, 4, 5, 6, 7, 8, 24, 44, 55, 77]);
  const fpos = ['C', 'C', 'C', 'C', 'LW', 'LW', 'LW', 'LW', 'RW', 'RW', 'RW', 'RW', pick(['C', 'LW', 'RW'])];
  for (const pos of fpos) mk(pos, [9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 26, 27, 28, 91, 97]);
  // captain + alternates
  const fwds = players.filter(p => p.position !== 'G' && p.position !== 'D').sort((a, b) => b.skill - a.skill);
  const ds = players.filter(p => p.position === 'D').sort((a, b) => b.skill - a.skill);
  fwds[1].letter = 'C'; ds[0].letter = 'A'; fwds[3].letter = 'A';
  return players;
}

// ---------------------------------------------------------------------------
function simulateGame(ctx, g, cutoff) {
  const H = g.home_team_id, A = g.away_team_id;
  const per = 1200;
  const roster = { [H]: ctx.rosters.get(H), [A]: ctx.rosters.get(A) };
  const strength = { [H]: ctx.strength.get(H) + 0.12, [A]: ctx.strength.get(A) };
  const lineup = { [H]: [], [A]: [] };
  const starter = {}, backup = {};
  for (const tid of [H, A]) {
    const rs = roster[tid];
    const skaters = rs.filter(p => p.position !== 'G');
    const scratch = new Set();
    const nScr = rnd(0, 2);
    for (let i = 0; i < nScr; i++) scratch.add(pick(skaters.filter(p => p.skill < 0.9)).id);
    const goalies = rs.filter(p => p.position === 'G');
    const st = R() < 0.68 ? goalies[0] : goalies[1];
    starter[tid] = st; backup[tid] = goalies.find(x => x !== st);
    lineup[tid] = rs.filter(p => !scratch.has(p.id));
  }
  const events = [];
  const opp = t => (t === H ? A : H);
  // penalties
  const pens = [];
  for (const tid of [H, A]) {
    const n = poisson(3.3);
    for (let i = 0; i < n; i++) {
      const [inf, pim] = pick(INFRACTIONS);
      const p = rnd(1, 3), t = rnd(15, per - 10);
      const who = weighted(lineup[tid].filter(x => x.position !== 'G'), x => (x.position === 'D' ? 1.3 : 1));
      pens.push({ type: 'penalty', team_id: tid, period: p, elapsed: t, player_id: who.id, pim, infraction: inf });
      if (inf === 'Fighting') {
        const o = pick(lineup[opp(tid)].filter(x => x.position !== 'G'));
        pens.push({ type: 'penalty', team_id: opp(tid), period: p, elapsed: t, player_id: o.id, pim: 5, infraction: 'Fighting' });
      }
    }
  }
  events.push(...pens);
  const activePens = (tid, p, t) => pens.filter(x => x.team_id === tid && x.period === p && [2, 4, 5].includes(x.pim)
    && t >= x.elapsed && t < x.elapsed + x.pim * 60).length;
  const goals = [];
  const addGoal = (tid, p, t, forced) => {
    const sc = weighted(lineup[tid].filter(x => x.position !== 'G'), x => x.skill);
    const pool = lineup[tid].filter(x => x.position !== 'G' && x.id !== sc.id);
    const r = R();
    const a1 = r < 0.92 ? weighted(pool, x => x.skill + 0.35) : null;
    const a2 = a1 && r < 0.62 ? weighted(pool.filter(x => x.id !== a1.id), x => x.skill + 0.45) : null;
    let strength = forced || 'EV';
    if (!forced) {
      const mine = activePens(tid, p, t), theirs = activePens(opp(tid), p, t);
      if (theirs > mine) strength = 'PP'; else if (mine > theirs) strength = 'SH';
    }
    goals.push({ type: 'goal', team_id: tid, period: p, elapsed: t, player_id: sc.id, assist1_id: a1 ? a1.id : null, assist2_id: a2 ? a2.id : null, strength });
  };
  for (const tid of [H, A]) {
    const ev = poisson(2.25 * strength[tid] / Math.max(0.6, strength[opp(tid)] * 0.55 + 0.45));
    for (let i = 0; i < ev; i++) addGoal(tid, rnd(1, 3), rnd(10, per - 5));
    for (const pn of pens.filter(x => x.team_id === opp(tid) && [2, 4].includes(x.pim) && x.infraction !== 'Fighting')) {
      if (R() < 0.14) addGoal(tid, pn.period, Math.min(per - 1, pn.elapsed + rnd(5, pn.pim * 60 - 5)), 'PP');
    }
    for (const pn of pens.filter(x => x.team_id === tid && x.pim === 2)) {
      if (R() < 0.025) addGoal(tid, pn.period, Math.min(per - 1, pn.elapsed + rnd(5, 110)), 'SH');
    }
  }
  const count = tid => goals.filter(x => x.team_id === tid).length;
  // empty net situations
  const diff = count(H) - count(A);
  if (Math.abs(diff) === 1 && R() < 0.45) {
    const trailing = diff > 0 ? A : H;
    const pullAt = rnd(1050, 1110);
    events.push({ type: 'goalie', team_id: trailing, period: 3, elapsed: pullAt, player_id: null });
    if (R() < 0.33) addGoal(opp(trailing), 3, rnd(pullAt + 5, per - 2), 'EN');
  }
  // OT / SO
  let final_type = 'REG', so_winner = null;
  if (count(H) === count(A)) {
    const otLen = periodLengthSec(4, g.game_type, ctx.settings);
    if (g.game_type === 'playoff') {
      let p = 4;
      for (;;) { if (R() < 0.7) { addGoal(R() < 0.5 ? H : A, p, rnd(20, otLen - 10)); break; } p++; }
      final_type = 'OT';
    } else if (R() < 0.58) { addGoal(R() < 0.52 ? H : A, 4, rnd(15, otLen - 5)); final_type = 'OT'; }
    else { final_type = 'SO'; so_winner = R() < 0.52 ? H : A; }
  }
  events.push(...goals);
  // goalie events: starters, occasional pull after a rough start
  for (const tid of [H, A]) {
    events.push({ type: 'goalie', team_id: tid, period: 1, elapsed: 0, player_id: starter[tid].id });
    const against = goals.filter(x => x.team_id === opp(tid) && x.strength !== 'EN').sort((a, b) => a.period - b.period || a.elapsed - b.elapsed);
    if (against.length >= 5 && R() < 0.5) {
      const g4 = against[3];
      if (g4.period <= 3) events.push({ type: 'goalie', team_id: tid, period: g4.period, elapsed: Math.min(per - 1, g4.elapsed + 1), player_id: backup[tid].id });
    }
  }
  // shots
  const shots = [];
  const lastP = Math.max(3, ...goals.map(x => x.period));
  for (const tid of [H, A]) {
    for (let p = 1; p <= lastP; p++) {
      const gIn = goals.filter(x => x.team_id === tid && x.period === p && x.strength !== 'EN').length;
      const base = p <= 3 ? rnd(5, 12) + Math.round((strength[tid] - 1) * 3) : rnd(1, 5);
      shots.push({ team_id: tid, period: p, shots: Math.max(gIn + rnd(0, 2), base + gIn) });
    }
  }
  // skaters on the ice for each goal (feeds plus/minus)
  const skatersOf = tid => lineup[tid].filter(x => x.position !== 'G');
  const onIce = (tid, must, nF, nD) => {
    const chosen = new Set(must.filter(Boolean));
    const fill = (pool, n) => {
      while (pool.filter(p => chosen.has(p.id)).length < n) {
        const cand = pool.filter(p => !chosen.has(p.id));
        if (!cand.length) break;
        chosen.add(weighted(cand, p => p.skill + 0.6).id);
      }
    };
    fill(skatersOf(tid).filter(p => p.position === 'D'), nD);
    fill(skatersOf(tid).filter(p => p.position !== 'D'), nF);
    return [...chosen].slice(0, 6);
  };
  for (const gl of goals) {
    const shape = { EV: [3, 3], PP: [3, 2], SH: [2, 3], EN: [3, 4] }[gl.strength] || [3, 3];
    gl.onIce = { for: onIce(gl.team_id, [gl.player_id, gl.assist1_id, gl.assist2_id], shape[0], 2), against: onIce(opp(gl.team_id), [], shape[1], 2) };
  }
  // cutoff for live games
  let evs = events, shs = shots;
  if (cutoff) {
    const before = e => e.period < cutoff.period || (e.period === cutoff.period && e.elapsed <= cutoff.elapsed);
    evs = events.filter(e => before(e) && !(e.type === 'goalie' && e.player_id === null));
    shs = shots.filter(s => s.period <= cutoff.period).map(s => (s.period === cutoff.period ? { ...s, shots: Math.round(s.shots * cutoff.elapsed / per) } : s));
    final_type = null; so_winner = null;
  }
  const hs = evs.filter(e => e.type === 'goal' && e.team_id === H).length + (so_winner === H ? 1 : 0);
  const as = evs.filter(e => e.type === 'goal' && e.team_id === A).length + (so_winner === A ? 1 : 0);
  // three stars
  let stars = [];
  if (!cutoff) {
    const pts = new Map();
    for (const e of evs) if (e.type === 'goal') {
      pts.set(e.player_id, (pts.get(e.player_id) || 0) + 1.15);
      if (e.assist1_id) pts.set(e.assist1_id, (pts.get(e.assist1_id) || 0) + 0.8);
      if (e.assist2_id) pts.set(e.assist2_id, (pts.get(e.assist2_id) || 0) + 0.6);
    }
    const winner = hs > as ? H : A;
    pts.set(starter[winner].id, (pts.get(starter[winner].id) || 0) + 1.5 + (hs === 0 || as === 0 ? 1.5 : 0));
    stars = [...pts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
  }
  // shots per player: every goal (except empty-net) is a shot, the rest spread by skill
  const pstats = new Map();
  const ps = id => { if (!pstats.has(id)) pstats.set(id, { shots: 0, toi: null }); return pstats.get(id); };
  for (const tid of [H, A]) {
    const sk = skatersOf(tid);
    for (const p of sk) ps(p.id);
    const total = shs.filter(x => x.team_id === tid).reduce((n, x) => n + x.shots, 0);
    const scored = evs.filter(e => e.type === 'goal' && e.team_id === tid && e.strength !== 'EN');
    for (const e of scored) ps(e.player_id).shots++;
    for (let i = scored.length; i < total; i++) ps(weighted(sk, p => (p.position === 'D' ? 0.55 : 1) * (p.skill + 0.5)).id).shots++;
    // time on ice for finished games (scorekeepers usually enter it after the game)
    if (!cutoff) {
      const otLen = periodLengthSec(4, g.game_type, ctx.settings);
      const lastOT = goals.filter(x => x.period >= 4).sort((a, b) => b.period - a.period || b.elapsed - a.elapsed)[0];
      const sec = 3600 + (final_type === 'SO' ? otLen : lastOT ? (lastOT.period - 4) * otLen + lastOT.elapsed : 0);
      const share = (list, weights, slots) => {
        const w = list.map((p, i) => (weights[i] || 0.5) * (0.9 + R() * 0.2));
        const sum = w.reduce((a, b) => a + b, 0);
        list.forEach((p, i) => { ps(p.id).toi = Math.round(sec * slots * w[i] / sum); });
      };
      share(sk.filter(p => p.position === 'D').sort((a, b) => b.skill - a.skill), [1.25, 1.2, 1.02, 0.97, 0.8, 0.74, 0.6], 2);
      share(sk.filter(p => p.position !== 'D').sort((a, b) => b.skill - a.skill), [1.2, 1.18, 1.15, 1.02, 1, 0.97, 0.86, 0.84, 0.8, 0.62, 0.6, 0.56, 0.5], 3);
    }
  }
  return { events: evs, shots: shs, lineup, final_type, so_winner, hs, as, stars, pstats };
}

function storeGame(ctx, g, sim, { live } = {}) {
  for (const tid of [g.home_team_id, g.away_team_id]) {
    for (const p of sim.lineup[tid]) run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, tid, p.id);
  }
  for (const e of sim.events) {
    const { onIce, ...ev } = e;
    const eid = insert('game_events', { game_id: g.id, ...ev });
    if (onIce) {
      const opp = e.team_id === g.home_team_id ? g.away_team_id : g.home_team_id;
      for (const pid of onIce.for) run('INSERT OR IGNORE INTO goal_onice (event_id, team_id, player_id) VALUES (?, ?, ?)', eid, e.team_id, pid);
      for (const pid of onIce.against) run('INSERT OR IGNORE INTO goal_onice (event_id, team_id, player_id) VALUES (?, ?, ?)', eid, opp, pid);
    }
  }
  for (const tid of [g.home_team_id, g.away_team_id]) {
    for (const p of sim.lineup[tid]) {
      const x = sim.pstats.get(p.id);
      if (x) run('INSERT OR REPLACE INTO game_player_stats (game_id, player_id, team_id, shots, toi) VALUES (?, ?, ?, ?, ?)', g.id, p.id, tid, x.shots, x.toi);
    }
  }
  for (const s of sim.shots) run('INSERT OR REPLACE INTO game_shots (game_id, team_id, period, shots) VALUES (?, ?, ?, ?)', g.id, s.team_id, s.period, s.shots);
  if (live) {
    run(`UPDATE games SET status = 'live', home_score = ?, away_score = ?, period = ?, intermission = 0, clock_remaining = ?, clock_running = ?, clock_set_at = ?,
      attendance = ?, officials = ? WHERE id = ?`, sim.hs, sim.as, live.period, live.remaining, live.running ? 1 : 0, Date.now(), rnd(350, 1400),
    `${pick(OFFICIALS)}, ${pick(OFFICIALS)} (Referees)`, g.id);
  } else {
    run(`UPDATE games SET status = 'final', home_score = ?, away_score = ?, final_type = ?, so_winner_team_id = ?, period = ?,
      star1_id = ?, star2_id = ?, star3_id = ?, attendance = ?, officials = ? WHERE id = ?`,
    sim.hs, sim.as, sim.final_type, sim.so_winner, sim.final_type === 'REG' ? 3 : 4,
    sim.stars[0] || null, sim.stars[1] || null, sim.stars[2] || null, rnd(280, 1650),
    `${pick(OFFICIALS)}, ${pick(OFFICIALS)} (Referees); ${pick(OFFICIALS)}, ${pick(OFFICIALS)} (Linesmen)`, g.id);
  }
}

function lastFridayOnOrBefore(iso) {
  let d = iso;
  while (dayOfWeek(d) !== 5) d = addDays(d, -1);
  return d;
}

function seedDemo() {
  R = mulberry32(20261204);
  const tz = LEAGUE.timezone;
  const today = todayISO(tz);
  const settings = { period_minutes: 20, ot_minutes: 5, playoff_ot_minutes: 20 };
  const out = {};
  tx(() => {
    wipe();
    setSettings(LEAGUE);
    const divIds = DIVISIONS.map(d => insert('divisions', d));

    // seasons: previous (complete with playoffs) + current (in progress)
    const curStart = lastFridayOnOrBefore(addDays(today, -84));
    const y = Number(curStart.slice(0, 4)) - (Number(curStart.slice(5, 7)) < 7 ? 1 : 0);
    const prevStart = lastFridayOnOrBefore(addDays(curStart, -364));
    const prevId = insert('seasons', { name: `${y - 1}-${String(y).slice(2)}`, start_date: prevStart, end_date: addDays(prevStart, 230), is_current: 0 });
    const curId = insert('seasons', { name: `${y}-${String(y + 1).slice(2)}`, start_date: curStart, end_date: addDays(curStart, 230), is_current: 1 });

    // teams
    const teamIds = [];
    const strength = new Map();
    TEAMS.forEach(([city, name, abbr, c1, c2, div, arena, founded], i) => {
      const slug = slugify(`${city} ${name}`);
      const id = insert('teams', {
        slug, city, name, abbr, division_id: divIds[div], primary_color: c1, secondary_color: c2,
        arena, arena_address: `${rnd(10, 990)} ${pick(['Main', 'King', 'Queen', 'Arena', 'Victoria', 'Centennial', 'Park', 'Water'])} St, ${city}, ON`,
        email: `info@${slug.replace(/-/g, '')}.example.com`, phone: `(555) 01${rnd(0, 9)}-${rnd(1000, 9999)}`,
        facebook: 'https://facebook.com/', instagram: 'https://instagram.com/', twitter: 'https://x.com/',
        tickets_info: `Adults $${rnd(10, 14)} · Seniors & Students $${rnd(7, 9)} · Kids 12 & under free. Season tickets available at the box office.`,
        about: `The ${city} ${name} have been a proud part of ${city} since ${founded}. Our club is committed to developing elite junior hockey players and outstanding young people, with a strong focus on academics, community service and a first-class game-day experience at ${arena}.\n\nCome out and support your hometown team — every home game features intermission contests, 50/50 draws and our famous canteen.`,
        founded: String(founded),
      });
      teamIds.push(id);
      strength.set(id, 0.78 + R() * 0.5);
      const staffRoles = ['General Manager', 'Head Coach', 'Associate Coach', 'Assistant Coach', 'Goaltending Coach', 'Athletic Therapist', 'Equipment Manager'];
      staffRoles.forEach((role, k) => insert('staff', { team_id: id, name: `${pick(FIRST)} ${pick(LAST)}`, role, sort_order: k }));
    });

    // players & rosters (both seasons; current season adds a couple of new faces)
    const rosters = new Map();
    const prevRosters = new Map();
    teamIds.forEach((tid, i) => {
      const players = makeRoster(i);
      const list = [];
      for (const p of players) {
        const { number, skill, save, letter, ...data } = p;
        const id = insert('players', data);
        run('INSERT INTO roster (season_id, team_id, player_id, number, letter) VALUES (?, ?, ?, ?, ?)', curId, tid, id, number, letter || null);
        list.push({ ...p, id });
      }
      rosters.set(tid, list);
      // previous season: most players returned; replace the 2 youngest with graduated veterans
      const prevList = [];
      const youngest = new Set([...list].filter(p => p.position !== 'G').sort((a, b) => b.birthdate.localeCompare(a.birthdate)).slice(0, 2).map(p => p.id));
      for (const p of list) {
        if (youngest.has(p.id)) {
          const grad = { first_name: pick(FIRST), last_name: pick(LAST), position: p.position, shoots: p.shoots, birthdate: `${rnd(2004, 2005)}-0${rnd(1, 9)}-1${rnd(0, 9)}`, hometown: pick(TOWNS), height: `6'${rnd(0, 3)}"`, weight: rnd(175, 205) };
          const gid = insert('players', grad);
          run('INSERT INTO roster (season_id, team_id, player_id, number) VALUES (?, ?, ?, ?)', prevId, tid, gid, p.number);
          prevList.push({ ...p, ...grad, id: gid, skill: p.skill + 0.4 });
        } else {
          run('INSERT INTO roster (season_id, team_id, player_id, number, letter) VALUES (?, ?, ?, ?, ?)', prevId, tid, p.id, p.number, p.letter || null);
          prevList.push({ ...p, skill: Math.max(0.2, p.skill * 0.85) });
        }
      }
      prevRosters.set(tid, prevList);
    });

    // schedules
    const homeTime = id => ['19:00', '19:30', '19:30', '20:00'][id % 4];
    const mkSchedule = (seasonId, start, seed) => {
      const res = generate({ teamIds, startDate: start, days: [5, 0], times: { 5: '19:30', 0: '14:00' }, meetings: 4, seed });
      return res.games.map(gm => {
        const time = dayOfWeek(gm.date) === 5 ? homeTime(gm.home_team_id) : ['13:30', '14:00', '14:00', '15:00'][gm.home_team_id % 4];
        const venue = TEAMS[teamIds.indexOf(gm.home_team_id)][6];
        return { ...gm, time, venue, season_id: seasonId };
      });
    };
    const prevGames = mkSchedule(prevId, prevStart, 11);
    const curGames = mkSchedule(curId, curStart, 29);

    // make sure "today" has games for the live demo
    if (!curGames.some(gm => gm.date === today)) {
      const next = curGames.find(gm => gm.date > today);
      if (next) { const d = next.date; for (const gm of curGames) if (gm.date === d) { gm.date = today; gm.time = homeTime(gm.home_team_id); } }
    }

    const ctxPrev = { rosters: prevRosters, strength: new Map([...strength].map(([k, v]) => [k, 0.75 + R() * 0.5])), settings };
    const ctxCur = { rosters, strength, settings };

    let n = 0;
    for (const gm of prevGames) {
      const id = insert('games', { season_id: gm.season_id, date: gm.date, time: gm.time, home_team_id: gm.home_team_id, away_team_id: gm.away_team_id, venue: gm.venue, game_number: String(++n) });
      storeGame(ctxPrev, { ...gm, id, game_type: 'regular' }, simulateGame(ctxPrev, { ...gm, id, game_type: 'regular' }));
    }

    // previous season playoffs, run through the league's playoff format (top 4 per division,
    // division semis and finals, then the league final), one round at a time
    const po = require('./lib/playoffs');
    const lastRegDate = prevGames[prevGames.length - 1].date;
    po.start(prevId, { start_date: addDays(lastRegDate, 5), gap: 2, time: '19:30', schedule: true });
    for (let guard = 0; guard < 10; guard++) {
      let g, last = lastRegDate;
      while ((g = get("SELECT * FROM games WHERE season_id = ? AND series_id IS NOT NULL AND status = 'scheduled' ORDER BY date, id LIMIT 1", prevId))) {
        storeGame(ctxPrev, g, simulateGame(ctxPrev, g));
        po.syncSeries(g.series_id);   // a decided series cancels its remaining games
        last = g.date;
      }
      const b = po.bracket(prevId);
      if (b.champion) { out.champion = b.champion.id; break; }
      po.nextRound(prevId, { start_date: addDays(last, 2), gap: 2, time: '19:30', schedule: true });
    }

    // current season: past games are final, today's first two games are live, the rest scheduled
    n = 0;
    let liveCount = 0;
    for (const gm of curGames) {
      const id = insert('games', { season_id: gm.season_id, date: gm.date, time: gm.time, home_team_id: gm.home_team_id, away_team_id: gm.away_team_id, venue: gm.venue, game_number: String(++n) });
      const g = { ...gm, id, game_type: 'regular' };
      if (gm.date < today) {
        storeGame(ctxCur, g, simulateGame(ctxCur, g));
      } else if (gm.date === today && liveCount < 2) {
        const cut = liveCount === 0 ? { period: 2, elapsed: 708 } : { period: 3, elapsed: 975 };
        const sim = simulateGame(ctxCur, g, cut);
        storeGame(ctxCur, g, sim, { live: { period: cut.period, remaining: 1200 - cut.elapsed, running: false } });
        liveCount++;
      }
    }

    // news
    seedNews(curId, teamIds, rosters, today, out.champion);

    // sponsors
    const sponsors = [['Northwoods Sport Supply', 'Presenting Partner'], ['Ridgeway Motors', 'Official Vehicle'], ['Lakehead Credit Union', 'Gold'],
      ['Blue Line Physiotherapy', 'Gold'], ['Granite Peak Insurance', 'Silver'], ['Timberline Dairy', 'Silver'], ['Riverstone Brewing Co.', 'Silver'], ['Centre Ice Pizza', 'Community']];
    sponsors.forEach(([name, tier], i) => insert('sponsors', { name, tier, url: 'https://example.com/', sort_order: i }));
    teamIds.forEach((tid, i) => {
      const t = TEAMS[i];
      [[`${t[0]} Home Hardware`, 'Gold'], [`${t[0]} Family Dental`, 'Silver'], [`${t[0]} Pizza & Wings`, 'Community']]
        .forEach(([name, tier], k) => insert('sponsors', { name, tier, team_id: tid, url: 'https://example.com/', sort_order: k }));
    });

    // users
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
    const adminPw = process.env.ADMIN_PASSWORD || 'admin123';
    const adminId = createUser(adminEmail, 'League Admin', adminPw, 'admin');
    createUser('scorekeeper@example.com', 'Game Night Scorekeeper', 'score123', 'scorekeeper');
    const mgrId = createUser('manager@example.com', 'Stallions Team Manager', 'team123', 'team', teamIds[1]);

    // protected / affiliate lists, drafts and trades
    seedMovement({ prevId, curId, y, teamIds, rosters, today, admin: { id: adminId, role: 'admin' }, mgr: { id: mgrId, role: 'team', team_id: teamIds[1] } });
    seedDiscipline({ curId, teamIds, today, admin: { id: adminId, role: 'admin' } });
    seedOfficials({ curId, adminId });
    out.users = [[adminEmail, adminPw, 'admin'], ['scorekeeper@example.com', 'score123', 'scorekeeper'], ['manager@example.com', 'team123', 'team manager (Stonebridge Stallions)']];
    out.games = prevGames.length + curGames.length;
  });
  require('./lib/penalties').backfill();   // link the seeded penalties to their lengths
  seedHomeDates();
  require('./lib/video').ensureDemo();      // a camera at each rink, playing a sample video
  ensureRecaps();                           // recaps of the latest games, on the site
  ensureAwards();                           // last season's award winners
  ensureHistory();                          // a few days of changes in the change history
  return out;
}

// The change history (history.js) has something in it in the demo: corrections the scorekeeper,
// the league office and a team manager made over the last two days, made the way the office pages
// make them. A demo from before the history existed gets them too.
function ensureHistory() {
  if (get('SELECT 1 AS x FROM changes LIMIT 1')) return 0;
  const history = require('./lib/history'), games = require('./lib/games');
  const user = role => get('SELECT * FROM users WHERE role = ? ORDER BY id LIMIT 1', role);
  const admin = user('admin'), sk = user('scorekeeper') || admin, mgr = user('team') || admin;
  const season = get('SELECT * FROM seasons WHERE is_current = 1 ORDER BY id DESC LIMIT 1');
  if (!admin || !season) return 0;
  let n = 0;
  const as = (who, hoursAgo, via, fn) => {
    try { history.as(who, fn, { via, at: Date.now() - hoursAgo * 3600e3 }); n++; } catch (e) { console.error('[demo] history:', e.message); }
  };
  // a recent game without a recap (a correction to one with a recap writes the recap again)
  const last = get(`SELECT * FROM games g WHERE season_id = ? AND status = 'final' AND game_type = 'regular' AND NOT EXISTS (SELECT 1 FROM recaps r WHERE r.game_id = g.id)
    ORDER BY date DESC, time DESC, id DESC LIMIT 1`, season.id);
  if (last) {
    // the scorekeeper adds the second assist they missed on a goal
    const goal = get("SELECT * FROM game_events WHERE game_id = ? AND type = 'goal' AND assist1_id IS NOT NULL AND assist2_id IS NULL ORDER BY period, elapsed LIMIT 1", last.id);
    const mate = goal && get(`SELECT l.player_id FROM game_lineups l JOIN players p ON p.id = l.player_id
      WHERE l.game_id = ? AND l.team_id = ? AND p.position != 'G' AND l.player_id NOT IN (?, ?) ORDER BY l.player_id LIMIT 1`, last.id, goal.team_id, goal.player_id || 0, goal.assist1_id);
    if (mate) as(sk, 40, `POST /admin/api/games/${last.id}/events/${goal.id}`, () => games.updateEvent(last.id, goal.id, { assist2_id: mate.player_id }));
    // the league office corrects the home team's third-period shots from the arena's sheet
    const shots = get('SELECT * FROM game_shots WHERE game_id = ? AND team_id = ? AND period = 3', last.id, last.home_team_id);
    if (shots) as(admin, 30, `POST /admin/api/games/${last.id}/shots`, () => games.setShots(last.id, last.home_team_id, 3, shots.shots + 2));
  }
  // a team manager gives a player a new number
  if (mgr.team_id) {
    const r = get("SELECT * FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active' AND letter IS NULL ORDER BY id LIMIT 1", season.id, mgr.team_id);
    const taken = new Set(all('SELECT number FROM roster WHERE season_id = ? AND team_id = ?', season.id, mgr.team_id).map(x => String(x.number)));
    const free = [27, 44, 71, 88, 93].find(x => !taken.has(String(x)));
    if (r && free) as(mgr, 22, `POST /admin/teams/${mgr.team_id}/roster`, () => run('UPDATE roster SET number = ? WHERE id = ?', String(free), r.id));
  }
  // the league office moves an upcoming game half an hour later
  const next = get("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND time IS NOT NULL AND time < '21:00' ORDER BY date, time LIMIT 1 OFFSET 3", season.id);
  if (next) {
    const [h, m] = next.time.split(':').map(Number), t = h * 60 + m + 30;
    as(admin, 8, `POST /admin/games/${next.id}`, () => run('UPDATE games SET time = ? WHERE id = ?', `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`, next.id));
  }
  // and adds a note to a suspension
  const s = get("SELECT * FROM suspensions WHERE status = 'active' AND notes IS NULL ORDER BY id DESC LIMIT 1");
  if (s) as(admin, 3, `POST /admin/suspensions/${s.id}`, () => run('UPDATE suspensions SET notes = ? WHERE id = ?', 'Reviewed the video with both coaches. The length stands.', s.id));
  return n;
}

// The demo league's whole history is on the site (its records count from its first season, and
// every player gets milestones), and the league office has named last season's award winners. A
// demo from before awards existed gets them too.
function ensureAwards() {
  if (!get("SELECT 1 AS x FROM settings WHERE key = 'history_complete'")) setSettings({ history_complete: '1' });
  const aw = require('./lib/awards'), records = require('./lib/records');
  aw.ensure();
  if (get('SELECT 1 AS x FROM awards LIMIT 1')) return 0;
  const prev = get('SELECT * FROM seasons WHERE is_current = 0 ORDER BY start_date DESC, id DESC LIMIT 1');
  const admin = get("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  if (!prev || !get("SELECT 1 AS x FROM games WHERE season_id = ? AND status = 'final' LIMIT 1", prev.id)) return 0;
  const type = name => aw.types().find(t => t.name === name);
  const sk = records.seasonPlayers(prev.id, 'regular').skaters;
  const byPts = [...sk].sort((a, b) => b.pts - a.pts || b.g - a.g);
  const first = require('./lib/stats').standings(prev.id).rows[0];
  const picks = [], used = new Set();
  const pick = (name, r, note) => { if (r) { picks.push([name, r, note(r)]); used.add(r.player.id); } };
  const fresh = r => !used.has(r.player.id);
  // the most valuable player: the top scorer of the first-place team
  pick('Most Valuable Player', first && byPts.find(r => r.team.id === first.team.id), r => `${r.g} goals and ${r.pts} points for the first-place ${first.team.name}`);
  pick('Top Defence Player', byPts.find(r => r.player.position === 'D' && fresh(r)), r => `${r.pts} points and a ${r.pm > 0 ? '+' : ''}${r.pm} plus/minus`);
  // playoff MVP: the champion's top playoff scorer
  const champ = require('./lib/playoffs').champion(prev.id);
  pick('Playoff MVP', champ && records.seasonPlayers(prev.id, 'playoff').skaters.filter(r => r.team.id === champ.id).sort((a, b) => b.pts - a.pts || b.g - a.g)[0],
    r => `${r.g} goals and ${r.pts} points in ${r.gp} playoff games`);
  // the rookie of the year: the best scorer among the youngest players
  pick('Rookie of the Year', sk.filter(r => r.player.birthdate && fresh(r)).sort((a, b) => String(b.player.birthdate).localeCompare(String(a.player.birthdate))).slice(0, 40)
    .sort((a, b) => b.pts - a.pts)[0], r => `${r.pts} points in ${r.gp} games`);
  // sportsmanship: few penalty minutes among the top 40 scorers
  pick('Sportsmanship Award', byPts.slice(0, 40).filter(fresh).sort((a, b) => a.pim - b.pim || b.pts - a.pts)[0], r => `${r.pts} points and ${r.pim} penalty minutes`);
  let n = 0;
  for (const [name, r, note] of picks) {
    const t = type(name);
    if (!t) continue;
    try { aw.name({ season_id: prev.id, award_type_id: t.id, player_id: r.player.id, team_id: r.team.id, note }, admin && admin.id); n++; } catch { /* already named */ }
  }
  const coachType = type('Coach of the Year');
  const coach = first && get("SELECT * FROM staff WHERE team_id = ? AND role LIKE '%Head Coach%' ORDER BY sort_order LIMIT 1", first.team.id);
  if (coachType && coach) { aw.name({ season_id: prev.id, award_type_id: coachType.id, person_name: coach.name, team_id: first.team.id, note: `Head Coach, ${first.w}-${first.l}-${first.otl + first.sol}` }, admin && admin.id); n++; }
  return n;
}

// The demo league publishes its game recaps (a real league starts with drafts it reads first), and
// one from before recaps existed gets them for its latest games
function ensureRecaps() {
  if (get("SELECT 1 AS x FROM settings WHERE key = 'recaps'")) return 0;
  setSettings({ recaps: 'publish' });
  return require('./lib/recap').backfill({ limit: 10, published: true });
}

// ---------------------------------------------------------------------------
// Player movement: lists, a completed and an upcoming draft, trades
// ---------------------------------------------------------------------------
const MINOR = ['Valley U16 AAA', 'Lakeshore U16 AAA', 'Capital U15 AAA', 'Seaway U16 AAA', 'Northern Lights U15 AAA', 'Quinte U16 AAA',
  'Upper Canada U15 AAA', 'Rideau Prep Academy', 'Kawartha U16 AAA', 'Eastern Shore U15 AAA', 'Highland U16 AAA', 'Frontenac U15 AAA'];
const JRB = ['Ridgeview Rangers (Jr. B)', 'Pine Lake Pioneers (Jr. B)', 'Stone River Rapids (Jr. C)', 'Maple Bay Mariners (Jr. B)',
  'Cedar Hill Comets (Jr. C)', 'Granite Falls Flyers (Jr. B)', 'Lakeside U18 AAA', 'Valley U18 AAA', 'Northern Lights U18 AAA'];

function seedMovement({ prevId, curId, y, teamIds, rosters, today, admin, mgr }) {
  const lists = require('./lib/lists');
  const draft = require('./lib/draft');
  const trades = require('./lib/trades');
  const { update: upd } = require('./db');
  const POS = ['C', 'C', 'LW', 'RW', 'D', 'D', 'LW', 'RW', 'G'];
  const kid = (born, teams) => ({
    first_name: pick(FIRST), last_name: pick(LAST), position: pick(POS), shoots: R() < 0.6 ? 'L' : 'R',
    birthdate: `${born}-${String(rnd(1, 12)).padStart(2, '0')}-${String(rnd(1, 28)).padStart(2, '0')}`,
    hometown: pick(TOWNS), current_team: pick(teams), height: `5'${rnd(6, 11)}"`, weight: rnd(130, 175),
  });
  const tryAdd = (listId, teamId, data, user = admin) => {
    try { return lists.addEntry(listId, teamId, data, user); } catch (e) { if (e.status && e.status < 500) return null; throw e; }
  };
  setSettings({ ap_game_limit: '10' });

  const protectedId = lists.createList({ name: 'Protected List', kind: 'protected', max_size: 40, exclusive: 1, public: 1, team_editable: 1, sort_order: 1,
    description: 'Each team may protect up to 40 players who are not yet on a junior roster. Only that team may sign a protected player.' });
  const affiliateId = lists.createList({ name: 'Affiliate List', kind: 'affiliate', max_size: 20, exclusive: 1, public: 1, team_editable: 1, sort_order: 2,
    description: 'Players each team may call up as affiliate players (AP). An AP player may dress for up to 10 regular-season games.' });
  const watchId = lists.createList({ name: 'Scouting Watch List', kind: 'custom', exclusive: 0, public: 0, team_editable: 1, sort_order: 3,
    description: 'Private list for your scouting staff. Only your team and the league office can see it.' });

  // ---- last summer's draft (complete) ----
  const d1 = draft.create({ name: `${y} Priority Draft`, season_id: prevId, draft_date: `${y}-06-06 18:00`, rounds: 3, order_type: 'straight', pick_seconds: 120, list_id: protectedId, public: 1,
    description: `Eligible players: born in ${y - 15}` });
  const prospect = (d, born, rank) => { try { draft.addProspect(d, { ...kid(born, MINOR), rank }); } catch (e) { if (!e.status) throw e; } };
  for (let i = 0; i < 42; i++) prospect(d1, y - 15, i + 1);
  draft.generate(d1);
  // a draft-day pick swap, approved before the draft
  const p1 = all('SELECT * FROM draft_picks WHERE draft_id = ? ORDER BY overall', d1);
  const tA = p1[2].team_id, tB = p1[9].team_id;
  const preTrade = trades.propose({ team_ids: [tA, tB], items: [
    { kind: 'pick', from_team_id: tA, to_team_id: tB, pick_id: p1[2].id },
    { kind: 'pick', from_team_id: tB, to_team_id: tA, pick_id: p1[9].id },
    { kind: 'pick', from_team_id: tB, to_team_id: tA, pick_id: p1.find(k => k.round === 2 && k.team_id === tB).id },
  ] }, admin);
  for (const t of [tA, tB]) trades.respond(preTrade, t, true, admin);
  trades.decide(preTrade, true, 'Approved before the draft', admin);
  upd('trades', preTrade, { created_at: `${y}-05-28 11:00:00`, decided_at: `${y}-06-02 15:30:00` });
  run('UPDATE trade_teams SET decided_at = ? WHERE trade_id = ?', `${y}-05-30 12:00:00`, preTrade);
  draft.start(d1);
  let k;
  let minute = 0;
  while ((k = draft.current(d1))) {
    const avail = draft.prospects(d1).filter(x => !x.pick);
    const choice = avail[Math.min(avail.length - 1, Math.floor(Math.pow(R(), 2.2) * 4))];
    draft.makePick(d1, { pick_id: k.id, prospect_id: choice.id }, admin);
    run('UPDATE draft_picks SET made_at = ? WHERE id = ?', `${y}-06-06 ${String(18 + Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00`, k.id);
    minute += rnd(2, 5);
  }
  run('UPDATE list_entries SET added_at = ? WHERE list_id = ?', `${y}-06-06 21:00:00`, protectedId);

  // ---- lists for every team ----
  teamIds.forEach((tid, i) => {
    for (let n = 0, want = rnd(7, 12); n < want; n++) tryAdd(protectedId, tid, kid(pick([y - 14, y - 15, y - 15, y - 16]), MINOR));
    for (let n = 0, want = rnd(5, 9); n < want; n++) tryAdd(affiliateId, tid, kid(pick([y - 16, y - 17, y - 17]), JRB));
    // call one affiliate player up; some have already dressed for a few games
    const aff = lists.entries(affiliateId, tid);
    if (aff.length) {
      const pid = lists.callUp(aff[0].id, curId, String(60 + i));
      const fin = all("SELECT id FROM games WHERE season_id = ? AND status = 'final' AND (home_team_id = ? OR away_team_id = ?) ORDER BY date DESC LIMIT ?", curId, tid, tid, rnd(0, 6));
      for (const g of fin) run('INSERT OR IGNORE INTO game_lineups (game_id, team_id, player_id) VALUES (?, ?, ?)', g.id, tid, pid);
    }
  });
  for (const [first, last, note, team] of [['Mathis', 'Leclerc', 'Fast skater, watch at Thanksgiving tournament', 'Capital U15 AAA'],
    ['Owen', 'Sinclair', 'Big D, needs to work on first pass', 'Highland U16 AAA'], ['Felix', 'Duguay', 'Ask his coach about his school plans', 'Rideau Prep Academy'],
    ['Cole', 'Whitfield', 'Goalie, very calm, went 6-1 at provincials', 'Seaway U16 AAA']]) {
    tryAdd(watchId, teamIds[1], { first_name: first, last_name: last, notes: note, current_team: team, birthdate: `${y - 14}-0${rnd(1, 9)}-1${rnd(0, 9)}` }, mgr);
  }

  // ---- next summer's draft (set up, not started) ----
  const d2 = draft.create({ name: `${y + 1} Priority Draft`, season_id: curId, draft_date: `${y + 1}-06-05 18:00`, rounds: 3, order_type: 'straight', pick_seconds: 90, list_id: protectedId, public: 1,
    description: `Eligible players: born in ${y - 14}` });
  for (let i = 0; i < 45; i++) prospect(d2, y - 14, i + 1);
  draft.generate(d2);
  const p2 = all('SELECT * FROM draft_picks WHERE draft_id = ? ORDER BY overall', d2);
  const pickOf = (tid, round) => p2.find(x => x.team_id === tid && x.round === round);

  // ---- trades this season ----
  const live = new Set(all("SELECT l.player_id FROM game_lineups l JOIN games g ON g.id = l.game_id WHERE g.status = 'live'").map(r => r.player_id));
  const liveTeams = new Set(all("SELECT home_team_id AS t FROM games WHERE status = 'live' UNION SELECT away_team_id FROM games WHERE status = 'live'").map(r => r.t));
  const quiet = teamIds.filter(t => !liveTeams.has(t) && t !== teamIds[1]);
  // players in today's live games only move in trades that are still pending
  const skater = (tid, pos, pending) => {
    const pool = rosters.get(tid).filter(p => (pos ? (pos === 'D' ? p.position === 'D' : !['D', 'G'].includes(p.position)) : p.position !== 'G') && (pending || !live.has(p.id)) && !p.letter)
      .sort((a, b) => a.skill - b.skill);
    return pool[Math.min(pool.length - 1, rnd(2, 5))];
  };
  const dated = (id, created, decided) => {
    upd('trades', id, { created_at: `${created} 10:15:00`, decided_at: decided ? `${decided} 16:40:00` : null });
    run('UPDATE trade_teams SET decided_at = ? WHERE trade_id = ? AND decided_at IS NOT NULL', `${decided || created} 12:00:00`, id);
  };
  const approve = (id, teams, note) => { for (const t of teams) { try { trades.respond(id, t, true, admin); } catch (e) { /* already accepted */ } } trades.decide(id, true, note, admin); };

  // 1. a picks-for-rights trade early in the season
  {
    const [a, b] = [quiet[0], quiet[1]];
    const rights = lists.entries(protectedId, a)[0];
    const id = trades.propose({ team_ids: [a, b], items: [
      { kind: 'list', from_team_id: a, to_team_id: b, entry_id: rights.id },
      { kind: 'pick', from_team_id: b, to_team_id: a, pick_id: pickOf(b, 3).id },
    ], notes: 'Rights for a third-rounder' }, admin);
    approve(id, [a, b]);
    dated(id, addDays(today, -52), addDays(today, -50));
  }
  // 2. a hockey trade from yesterday: forward for a defenceman and a pick
  {
    const [a, b] = [quiet[2], quiet[3]];
    const f = skater(a, 'F'), dm = skater(b, 'D');
    const id = trades.propose({ team_ids: [a, b], items: [
      { kind: 'player', from_team_id: a, to_team_id: b, player_id: f.id },
      { kind: 'player', from_team_id: b, to_team_id: a, player_id: dm.id },
      { kind: 'pick', from_team_id: b, to_team_id: a, pick_id: pickOf(b, 2).id },
    ], notes: 'Both teams fill a need at the deadline' }, admin);
    approve(id, [a, b], 'Approved. Both players are eligible to play immediately.');
    dated(id, addDays(today, -2), addDays(today, -1));
  }
  // 3. a three-team trade
  {
    const [a, b, c] = [quiet[4], quiet[5], quiet[6] || quiet[0]];
    const id = trades.propose({ team_ids: [a, b, c], items: [
      { kind: 'player', from_team_id: a, to_team_id: b, player_id: skater(a, 'F').id },
      { kind: 'pick', from_team_id: b, to_team_id: c, pick_id: pickOf(b, 1).id },
      { kind: 'player', from_team_id: c, to_team_id: a, player_id: skater(c, 'D').id },
      { kind: 'other', from_team_id: c, to_team_id: b, description: 'Future considerations' },
    ] }, admin);
    approve(id, [a, b, c]);
    dated(id, addDays(today, -4), addDays(today, -3));
  }
  // 4. waiting for the Stallions to answer
  {
    const a = quiet[0], stb = teamIds[1];
    const id = trades.propose({ team_ids: [a, stb], items: [
      { kind: 'player', from_team_id: a, to_team_id: stb, player_id: skater(a, 'D', true).id },
      { kind: 'player', from_team_id: stb, to_team_id: a, player_id: skater(stb, 'F', true).id },
      { kind: 'pick', from_team_id: stb, to_team_id: a, pick_id: pickOf(stb, 3).id },
    ], notes: 'We need help up front and can give you a steady defenceman.' }, admin);
    upd('trades', id, { proposed_by_team_id: a });
    trades.respond(id, a, true, admin);
    dated(id, addDays(today, -1));
  }
  // 5. both teams accepted, waiting for league approval
  {
    const [a, b] = [quiet[1], quiet[3]];
    const id = trades.propose({ team_ids: [a, b], items: [
      { kind: 'player', from_team_id: a, to_team_id: b, player_id: skater(a, null, true).id },
      { kind: 'pick', from_team_id: b, to_team_id: a, pick_id: pickOf(b, 3).id },
    ] }, admin);
    upd('trades', id, { proposed_by_team_id: b });
    for (const t of [a, b]) trades.respond(id, t, true, admin);
    dated(id, addDays(today, -1));
  }

  seedWaivers({ curId, teamIds, quiet, y, today, admin, mgr, protectedId });
}

// ---------------------------------------------------------------------------
// Waivers: players from Ontario aged 15 to 17 released from the protected list wait 2 business days
// for claims. One released after nobody claimed, one claimed, one with claims to decide, two still open.
// ---------------------------------------------------------------------------
function seedWaivers({ curId, teamIds, quiet, y, today, admin, mgr, protectedId }) {
  const W = require('./lib/waivers');
  const lists = require('./lib/lists');
  setSettings({ waivers_on: '1', waiver_places: 'ON', waiver_age_min: '15', waiver_age_max: '17', waiver_days: '2', waiver_hour: '17', waiver_order: 'standings',
    waiver_holidays: W.addHolidays(W.addHolidays('', y), y + 1) });
  const list = lists.getList(protectedId);
  // a player each team could release onto waivers (not one it has just claimed)
  const used = new Set();
  const fits = tid => lists.entries(protectedId, tid).find(e => !e.waiver && !used.has(e.id) && W.needs(e, list).applies);
  const now = Date.now(), HOUR = 3600000;
  const at = (date, time) => zonedEpoch(date, time, LEAGUE.timezone);
  const stb = teamIds[1];
  const [t1, t2, t3, t4, t5] = [quiet[1], quiet[2], quiet[3], quiet[4], quiet[5] || quiet[0]];
  const put = (tid, placed) => {
    const e = fits(tid);
    if (e) used.add(e.id);
    return e ? get('SELECT * FROM waivers WHERE id = ?', W.place(e.id, admin, { now: placed })) : null;
  };
  const claimBy = (w, tid, at2, note) => W.claim(w.id, tid, tid === stb ? mgr : admin, { note, now: at2 });

  // 1. three weeks ago: nobody claimed the player, so they were released
  const w1 = put(t2, at(addDays(today, -23), '10:20'));
  if (w1) W.process(w1.clears_at + 60000);
  // 2. two weeks ago: two claims, and the league approved the one first in waiver order (the team
  // lower in the standings: the Stallions, against the top team, unless the Stallions are on top)
  const w2 = put(t3, at(addDays(today, -16), '14:05'));
  if (w2) {
    const rank = new Map(require('./lib/stats').standings(curId).rows.map(r => [r.team.id, r.rank]));
    const top = teamIds.filter(t => t !== t3 && t !== stb).sort((a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99))[0];
    claimBy(w2, top, w2.placed_at + 20 * HOUR, 'We have room on our list and saw the player at provincials.');
    claimBy(w2, stb, w2.placed_at + 26 * HOUR, 'Lives 15 minutes from our rink.');
    const first = W.ordered(W.getWaiver(w2.id).claims)[0];
    W.decide(first.id, true, admin, { note: `Approved: the ${first.team.name} are first in waiver order.`, now: w2.clears_at + 17 * HOUR });
  }
  // 3. claims closed last week: two claims for the league to decide
  const w3 = put(t4, at(addDays(today, -9), '11:45'));
  if (w3) {
    claimBy(w3, t1, w3.placed_at + 5 * HOUR);
    claimBy(w3, stb, w3.placed_at + 30 * HOUR, 'Fills our need on defence for next season.');
    W.process(w3.clears_at + 60000);
  }
  // 4. on waivers since yesterday, with one claim in already
  const w4 = put(t1, Math.min(now - 2 * HOUR, at(addDays(today, -1), '15:30')));
  if (w4) claimBy(w4, t5, Math.min(now - HOUR, w4.placed_at + 3 * HOUR));
  // 5. the Stallions released a player this morning
  const e5 = fits(stb);
  if (e5) W.release(e5.id, mgr, { now: Math.min(now - 30 * 60000, Math.max(at(today, '09:10'), now - 6 * HOUR)) });
  W.process(now);
}

// ---------------------------------------------------------------------------
// Discipline: suspensions in progress, served and upcoming, plus penalties waiting for review
// ---------------------------------------------------------------------------
function seedDiscipline({ curId, teamIds, today, admin }) {
  const susp = require('./lib/suspensions');
  const q = ids => ids.map(() => '?').join(',');
  const finals = tid => all(`SELECT * FROM games WHERE season_id = ? AND (home_team_id = ? OR away_team_id = ?) AND status = 'final' AND game_type = 'regular'
    ORDER BY date DESC, time DESC, id DESC`, curId, tid, tid);
  const penalty = (g, tid, pid, infraction, pim) => insert('game_events', { game_id: g.id, type: 'penalty', team_id: tid, period: 3, elapsed: rnd(300, 1100), player_id: pid, pim, infraction });

  // Suspend a depth player who has no points or penalties in the games he has to miss, then take him out of
  // those games so the scoresheets agree: off the lineup, a dressed teammate in his on-ice spots, his shots to a teammate.
  function scratch(gid, tid, pid) {
    const mates = all(`SELECT l.player_id FROM game_lineups l JOIN players p ON p.id = l.player_id
      WHERE l.game_id = ? AND l.team_id = ? AND l.player_id != ? AND p.position != 'G' ORDER BY l.player_id`, gid, tid, pid).map(r => r.player_id);
    for (const o of all('SELECT o.event_id FROM goal_onice o JOIN game_events e ON e.id = o.event_id WHERE e.game_id = ? AND o.player_id = ?', gid, pid)) {
      const on = new Set(all('SELECT player_id FROM goal_onice WHERE event_id = ?', o.event_id).map(r => r.player_id));
      const sub = mates.find(m => !on.has(m));
      run('DELETE FROM goal_onice WHERE event_id = ? AND player_id = ?', o.event_id, pid);
      if (sub) run('INSERT INTO goal_onice (event_id, team_id, player_id) VALUES (?, ?, ?)', o.event_id, tid, sub);
    }
    const ps = get('SELECT * FROM game_player_stats WHERE game_id = ? AND player_id = ?', gid, pid);
    if (ps && ps.shots && mates.length) run('UPDATE game_player_stats SET shots = COALESCE(shots, 0) + ? WHERE game_id = ? AND player_id = ?', ps.shots, gid, mates[0]);
    run('DELETE FROM game_player_stats WHERE game_id = ? AND player_id = ?', gid, pid);
    run('DELETE FROM game_lineups WHERE game_id = ? AND player_id = ?', gid, pid);
  }
  function suspendPlayer(tid, data, incident) {
    const pool = all(`SELECT r.player_id FROM roster r JOIN players p ON p.id = r.player_id
      LEFT JOIN (SELECT player_id AS pid, COUNT(*) AS n FROM game_events GROUP BY player_id) e ON e.pid = r.player_id
      WHERE r.season_id = ? AND r.team_id = ? AND r.status = 'active' AND r.letter IS NULL AND p.position != 'G'
      ORDER BY COALESCE(e.n, 0), r.player_id`, curId, tid);
    for (const { player_id: pid } of pool) {
      if (incident && !get('SELECT 1 FROM game_lineups WHERE game_id = ? AND player_id = ?', incident.id, pid)) continue;
      const id = susp.create({ team_id: tid, person: `player:${pid}`, game_id: incident ? incident.id : '', ...data }, admin);
      const gids = susp.getSuspension(id).covered.filter(g => g.status !== 'scheduled').map(g => g.id);
      const busy = gids.length && get(`SELECT 1 AS x FROM game_events WHERE game_id IN (${q(gids)}) AND (player_id = ? OR assist1_id = ? OR assist2_id = ?) LIMIT 1`, ...gids, pid, pid, pid);
      if (busy) { susp.remove(id); continue; }
      for (const gid of gids) scratch(gid, tid, pid);
      if (incident && data.infraction) run('UPDATE suspensions SET event_id = ? WHERE id = ?', penalty(incident, tid, pid, data.infraction, data.pim || 20), id);
      return id;
    }
    return null;
  }

  // 1. Stallions forward: match penalty two games ago, 3 games, one served (the team manager sees this one)
  {
    const tid = teamIds[1];
    const g = finals(tid)[1];
    suspendPlayer(tid, { infraction: 'Match penalty: checking to the head', kind: 'games', games: 3, public: 1, pim: 20,
      notes: 'Video reviewed with both clubs. Second head contact of the season.' }, g);
  }
  // 2. A head coach: game misconduct for abuse of officials in the last game, misses the next one
  {
    const tid = teamIds[4];
    const g = finals(tid)[0];
    const coach = get("SELECT * FROM staff WHERE team_id = ? AND role = 'Head Coach'", tid) || get('SELECT * FROM staff WHERE team_id = ? ORDER BY sort_order LIMIT 1', tid);
    const ev = penalty(g, tid, null, 'Game misconduct: abuse of officials', 10);
    susp.create({ team_id: tid, person: `staff:${coach.id}`, game_id: g.id, event_id: ev, infraction: 'Abuse of officials', kind: 'games', games: 1, public: 1 }, admin);
  }
  // 3. Served earlier this season
  {
    const tid = teamIds[2];
    const list = finals(tid);
    const g = list[Math.min(list.length - 1, 12)];
    suspendPlayer(tid, { infraction: 'Fighting: third major of the season', kind: 'games', games: 2, public: 1, pim: 5 }, g);
  }
  // 4. Off-ice: suspended until a date
  suspendPlayer(teamIds[6], { infraction: 'Conduct detrimental to the league', kind: 'date', start_date: today, end_date: addDays(today, 9), public: 1 }, null);
  // 5. Indefinite, pending a league hearing
  suspendPlayer(teamIds[9], { infraction: 'Under league review: spearing', kind: 'indefinite', start_date: today, public: 1 }, null);

  // Penalties waiting for the league to decide
  {
    const tid = teamIds[3];
    const g = finals(tid)[0];
    const pid = (get(`SELECT l.player_id FROM game_lineups l JOIN players p ON p.id = l.player_id WHERE l.game_id = ? AND l.team_id = ? AND p.position = 'D' LIMIT 1`, g.id, tid) || {}).player_id;
    if (pid) penalty(g, tid, pid, 'Match penalty: kneeing', 20);
    const t2 = teamIds[7];
    const g2 = finals(t2)[0];
    const p2 = (get(`SELECT l.player_id FROM game_lineups l JOIN players p ON p.id = l.player_id WHERE l.game_id = ? AND l.team_id = ? AND p.position != 'G' LIMIT 1 OFFSET 3`, g2.id, t2) || {}).player_id;
    if (p2) penalty(g2, t2, p2, 'Gross misconduct', 10);
  }

  // when the league entered them: the day after the game, or yesterday afternoon (for the daily report)
  for (const x of all('SELECT s.id, g.date FROM suspensions s LEFT JOIN games g ON g.id = s.game_id')) {
    const at = x.date ? zonedEpoch(addDays(x.date, 1), '11:00', LEAGUE.timezone) : zonedEpoch(addDays(today, -1), '15:30', LEAGUE.timezone);
    run('UPDATE suspensions SET created_at = ? WHERE id = ?', new Date(Math.min(at, Date.now() - 60000)).toISOString().slice(0, 19).replace('T', ' '), x.id);
  }
}

// ---------------------------------------------------------------------------
// Officials: the league's referees and linesmen, a crew for every game this season, game sheets
// signed at the rink (the latest game day's still to sign), and reports officials sent
// ---------------------------------------------------------------------------
const REFEREES = [['Marc', 'Leduc'], ['Jordan', 'Brennan'], ['Simon', 'Ouimet'], ['Kyle', 'Patterson'], ['Denis', 'Lachance'], ['Ryan', 'Hughes'], ['Pierre', 'Gingras'],
  ['Tyler', 'Morrow'], ['Adam', 'Fischer'], ['Chantal', 'Belisle'], ['Benoît', 'Sauvé'], ['Nathan', 'Kirkland'], ['Kelsey', 'Morin'], ['Graham', 'Doyle']];
const LINESMEN = [['Luc', 'Tremblay'], ['Evan', 'MacLeod'], ['Sean', "O'Brien"], ['Patrick', 'Gauthier'], ['Matt', 'Kowalski'], ['Daniel', 'Roy'],
  ['Chris', 'Hamelin'], ['Jacob', 'Ferris'], ['Olivier', 'Paquette'], ['Liam', 'Sinclair'], ['Josh', 'Bergeron'], ['Andrew', 'Wylie'], ['Tom', 'Reddick']];

function seedOfficials({ curId, adminId }) {
  const off = require('./lib/officials');
  const tz = LEAGUE.timezone, now = Date.now();
  const ascii = v => v.normalize('NFD').replace(/[^A-Za-z]/g, '').toLowerCase();
  const used = new Set();
  const sweater = () => { let n; do n = rnd(2, 99); while (used.has(n)); used.add(n); return String(n); };
  const add = ([first_name, last_name], role, i, extra = {}) => insert('officials', {
    first_name, last_name, role, number: sweater(), level: role === 'referee' ? (i < 5 ? 'Level 5' : 'Level 4') : 'Level 3',
    email: `${ascii(first_name)}.${ascii(last_name)}@officials.example.com`, phone: `(555) 02${rnd(0, 9)}-${rnd(1000, 9999)}`, active: 1, created_at: now, ...extra,
  });
  REFEREES.forEach((n, i) => add(n, 'referee', i, i === REFEREES.length - 1 ? { active: 0, notes: 'Off for the season after knee surgery. Back next fall.' }
    : i === 0 ? { notes: 'Referee-in-chief. Supervises the league\'s younger officials.' } : {}));
  LINESMEN.forEach((n, i) => add(n, 'linesman', i, i === 4 ? { notes: 'Can also referee. Not on Sundays before 2 PM.' } : {}));

  // a crew for every game this season, two referees and two linesmen, spread evenly
  const pool = all('SELECT * FROM officials WHERE active = 1'), load = new Map(), byDay = new Map();
  for (const g of all("SELECT id, date, time FROM games WHERE season_id = ? AND status != 'cancelled' AND auto_cancelled = 0 ORDER BY date, time, id", curId)) {
    if (!byDay.has(g.date)) byDay.set(g.date, []);
    byDay.get(g.date).push({ ...g, places: { referee: [null, null], linesman: [null, null] } });
  }
  for (const day of byDay.values()) {
    off.suggest(day, pool, load);
    for (const r of day) for (const role of Object.keys(off.ROLES)) {
      r.places[role].filter(Boolean).forEach((oid, slot) => run('INSERT INTO game_officials (game_id, official_id, role, slot) VALUES (?, ?, ?, ?)', r.id, oid, role, slot));
    }
  }
  run('UPDATE games SET officials = NULL WHERE season_id = ?', curId);   // the crews say it now

  // the game sheets: a coach of each team signs, then the referee
  const scorer = (get("SELECT id FROM users WHERE role = 'scorekeeper' ORDER BY id LIMIT 1") || {}).id || null;
  const coach = tid => get("SELECT * FROM staff WHERE team_id = ? ORDER BY role = 'Head Coach' DESC, sort_order, id LIMIT 1", tid);
  const referee = gid => off.crew(gid).find(o => o.crew_role === 'referee');
  const sign = (g, side, who, at, { typed } = {}) => run(`INSERT INTO game_signoffs (game_id, side, name, title, official_id, staff_id, signature, signed_at, user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, g.id, side, who.name, side === 'referee' ? 'Referee' : who.role, side === 'referee' ? who.id : null, side === 'referee' ? null : who.id,
  typed ? null : off.scribble(who.name, R), at, scorer);
  const finals = all("SELECT * FROM games WHERE season_id = ? AND status = 'final' ORDER BY date, time, id", curId);
  const lastDay = finals.length ? finals[finals.length - 1].date : null;
  const byOffice = finals[Math.max(0, finals.length - 40)];
  finals.forEach((g, i) => {
    const end = zonedEpoch(g.date, g.time, tz) + (150 + rnd(0, 25)) * 60000, ref = referee(g.id);
    if (g === byOffice) { run('UPDATE games SET official_at = ?, official_by = ? WHERE id = ?', end + 86400000, adminId, g.id); return; }   // a paper game sheet
    if (g.date === lastDay && i % 3) return;   // still to sign
    sign(g, 'away', coach(g.away_team_id), end, { typed: i % 17 === 5 });
    sign(g, 'home', coach(g.home_team_id), end + 60000);
    if (g.date === lastDay || !ref) return;   // the coaches signed; the referee hasn't yet
    sign(g, 'referee', ref, end + 120000);
    run('UPDATE games SET official_at = ?, official_by = ? WHERE id = ?', end + 120000, scorer, g.id);
  });

  // reports: the one behind the head coach's suspension (decided), and two waiting for the league
  const report = (g, data) => {
    const ref = data.by || referee(g.id), at = (g.official_at || zonedEpoch(g.date, g.time, tz) + 160 * 60000) + 5 * 60000;
    return insert('incident_reports', { game_id: g.id, reporter: ref.name, official_id: ref.id, created_by: scorer, created_at: Math.min(at, now - 3600000), ...data.row });
  };
  const s = get("SELECT * FROM suspensions WHERE staff_id IS NOT NULL AND infraction = 'Abuse of officials' ORDER BY id LIMIT 1");
  if (s && s.game_id) {
    const g = get('SELECT * FROM games WHERE id = ?', s.game_id);
    report(g, { row: {
      event_id: s.event_id, team_id: s.team_id, staff_id: s.staff_id, person_name: s.person_name, kind: 'Abuse of an official',
      body: `After a goal was waved off in the third period, the head coach left the bench door and came onto the ice toward me, shouting and swearing. I warned the coach once and assessed a bench minor. The coach kept shouting from the bench, threw a water bottle onto the ice and had to be told twice to leave. I assessed a game misconduct for abuse of officials. Both linesmen saw and heard all of it.`,
      status: 'closed', decision: 'suspension', suspension_id: s.id, decided_by: adminId, decided_at: now - 2 * 3600000,
    } });
  }
  const kneeing = get("SELECT e.*, p.first_name, p.last_name FROM game_events e JOIN players p ON p.id = e.player_id WHERE e.infraction = 'Match penalty: kneeing' ORDER BY e.id LIMIT 1");
  if (kneeing) {
    report(get('SELECT * FROM games WHERE id = ?', kneeing.game_id), { row: {
      event_id: kneeing.id, team_id: kneeing.team_id, player_id: kneeing.player_id, person_name: `${kneeing.first_name} ${kneeing.last_name}`, kind: 'Match penalty',
      body: 'Late in the third period the player skated toward an opponent along the half boards and stuck out a knee as the opponent moved the puck. The two knees hit. The opponent left the game with a leg injury and did not return. I assessed a match penalty for kneeing, a deliberate attempt to injure. Both linesmen had a clear view from the bench side.',
    } });
  }
  const recent = finals.filter(g => g.date === lastDay)[1];
  if (recent) {
    const lines = off.crew(recent.id).find(o => o.crew_role === 'linesman');
    report(recent, { by: lines || undefined, row: {
      person_name: "Spectators behind the visitors' bench", kind: 'Spectators',
      body: "During the second intermission a spectator threw a cup of coffee at the visiting players as they left the ice. Arena staff removed the spectator and nobody was hurt. The home team's staff helped right away. The league may want to ask the arena about a screen behind that bench.",
    } });
  }
}

// A demo league from before officials existed gets its referees and linesmen, a crew for every game
// this season, signed game sheets and a few reports (with the demo games, like the demo cameras)
function ensureOfficials() {
  if (get('SELECT 1 AS x FROM officials LIMIT 1')) return 0;
  const cur = get('SELECT id FROM seasons WHERE is_current = 1 ORDER BY id DESC LIMIT 1');
  const admin = get("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
  if (!cur || !admin) return 0;
  R = mulberry32(20261205);
  tx(() => seedOfficials({ curId: cur.id, adminId: admin.id }));
  return get('SELECT COUNT(*) AS n FROM officials').n;
}

function seedNews(seasonId, teamIds, rosters, today, champId) {
  const team = i => TEAMS[i];
  const tName = tid => { const t = TEAMS[teamIds.indexOf(tid)]; return `${t[0]} ${t[1]}`; };
  const star = tid => [...rosters.get(tid)].filter(p => p.position !== 'G').sort((a, b) => b.skill - a.skill)[0];
  const goalie = tid => rosters.get(tid).find(p => p.position === 'G');
  const items = [];
  const s1 = star(teamIds[1]), s2 = star(teamIds[8]), g1 = goalie(teamIds[4]), s3 = star(teamIds[6]);
  items.push({
    title: `${s1.first_name} ${s1.last_name} named Player of the Week`, days: 2, featured: 1,
    summary: `The ${tName(teamIds[1])} forward put up a multi-point weekend to earn league honours.`,
    body: `**${s1.first_name} ${s1.last_name}** of the ${tName(teamIds[1])} has been named the league's Player of the Week.\n\nThe ${s1.hometown} native was a force at both ends of the rink, driving play on the top line and chipping in on the power play.\n\n> "He's been our most consistent player since the first day of camp," said the Stallions' head coach. "Nobody works harder."\n\n### Honourable mentions\n- ${s2.first_name} ${s2.last_name} (${tName(teamIds[8])})\n- ${g1.first_name} ${g1.last_name} (${tName(teamIds[4])})`,
  });
  items.push({
    title: 'Live scoring now available for every game', days: 4, featured: 1,
    summary: 'Follow every goal, penalty and shot in real time from the rink with our new live game centre.',
    body: 'Fans can now follow every league game **live**. Goals, assists, penalties, shots on goal and the game clock update instantly on the scoreboard, the game centre and every team website.\n\n- Open any game from the **Scores** page to see the live game centre\n- Team websites show their club\'s game live on the home page\n- Subscribe to your team\'s schedule in Google, Apple or Outlook calendars from any team page\n\nScorekeepers enter the action from a tablet or phone at the scorer\'s bench, and the stats, standings and leaders update the moment the game goes final.',
  });
  items.push({
    title: 'Showcase Weekend returns this winter', days: 6, featured: 0,
    summary: 'All twelve clubs will gather for a three-day showcase in front of college and junior A scouts.',
    body: 'The league\'s annual **Showcase Weekend** returns this season with all twelve member clubs playing at a single venue over three days.\n\nThe event regularly draws dozens of scouts from college, university and junior A programs. Full schedule details will be posted on the Scores & Schedule page.',
  });
  items.push({
    title: `${g1.first_name} ${g1.last_name} stops 41 in Miners victory`, days: 8, team: teamIds[4],
    summary: `The Ironwood netminder was outstanding as the Miners held on for two big points.`,
    body: `**${g1.first_name} ${g1.last_name}** turned aside 41 shots to backstop the Ironwood Miners to a hard-fought road win.\n\nThe Miners return home this weekend at ${team(4)[6]}. Tickets are available at the door.`,
  });
  items.push({
    title: `${tName(champId)} raise championship banner`, days: 80, featured: 0,
    summary: 'Last season\'s league champions celebrated with their fans on opening night.',
    body: `The **${tName(champId)}** unveiled their league championship banner before a packed house on opening night.\n\nCheck out last season's full playoff results on the Playoffs page.`,
  });
  items.push({
    title: `${s3.first_name} ${s3.last_name} commits to university program`, days: 10, team: teamIds[6],
    summary: 'The Mariners standout will continue his hockey career while pursuing his studies.',
    body: `Bayview Mariners forward **${s3.first_name} ${s3.last_name}** has committed to a university hockey program for next season.\n\n"This is what our program is all about," said the Mariners' general manager.`,
  });
  items.push({
    title: 'League announces Hockey Fights Cancer week', days: 12,
    summary: 'Every club will wear specialty jerseys to be auctioned in support of local cancer care.',
    body: 'All twelve member clubs will take part in **Hockey Fights Cancer week**. Specialty jerseys will be worn during warm-up and auctioned online, with all proceeds supporting regional cancer care centres.',
  });
  items.push({
    title: 'Officials development camp a success', days: 20,
    summary: 'Twenty-four officials took part in the league\'s fall development camp.',
    body: 'The league hosted its fall officials development camp, with on-ice sessions, video review and fitness testing.',
  });
  teamIds.forEach((tid, i) => {
    const st = star(tid);
    items.push({
      title: `${team(i)[1]} announce ${st.last_name} as captain`, days: 60 + i, team: tid,
      summary: `${st.first_name} ${st.last_name} will wear the "C" for the ${tName(tid)} this season.`,
      body: `The ${tName(tid)} are proud to announce that **${st.first_name} ${st.last_name}** will serve as team captain this season.\n\n"He leads by example every single day," said the head coach.`,
    });
    items.push({
      title: `${team(i)[1]} host Minor Hockey Night`, days: 3 + (i % 9), team: tid,
      summary: `Minor hockey players in jersey get in free at the next ${team(i)[1]} home game.`,
      body: `Wear your minor hockey jersey to our next home game at **${team(i)[6]}** and get in free! Players will be on hand for autographs after the game.`,
    });
  });
  for (const it of items) {
    const date = addDays(today, -it.days);
    const slug = slugify(it.title) + '-' + date.replace(/-/g, '').slice(2);
    insert('news', { slug, title: it.title, summary: it.summary, body: it.body, team_id: it.team || null, author: it.team ? 'Team Media' : 'League Office', featured: it.featured || 0, published: 1, published_at: `${date} 1${rnd(0, 9)}:00:00` });
  }
}

// A brand-new database: nothing in it at all. Seeding starts by wiping, so a league that has
// any users, teams or seasons is never treated as empty.
function isEmpty() {
  return !get('SELECT 1 FROM users LIMIT 1') && !get('SELECT 1 FROM teams LIMIT 1') && !get('SELECT 1 FROM seasons LIMIT 1');
}

// The demo league's home dates: every team's home games this season are its booked ice, plus a few
// spare dates for two teams, and matchups that match the demo schedule (everyone 4 times).
function seedHomeDates() {
  const cur = get('SELECT id FROM seasons WHERE is_current = 1');
  if (!cur) return;
  tx(() => {
    run(`INSERT OR IGNORE INTO home_dates (season_id, team_id, date, time, venue)
      SELECT season_id, home_team_id, date, time, venue FROM games WHERE season_id = ? AND game_type = 'regular' AND status != 'cancelled'`, cur.id);
    const teams = all('SELECT id, arena FROM teams WHERE active = 1 ORDER BY id').slice(0, 2);
    const last = get("SELECT MAX(date) AS d FROM games WHERE season_id = ? AND game_type = 'regular'", cur.id).d;
    teams.forEach((t, i) => {
      for (let k = 1; k <= 2 + i; k++) run('INSERT OR IGNORE INTO home_dates (season_id, team_id, date, time, venue, notes) VALUES (?, ?, ?, ?, ?, ?)',
        cur.id, t.id, addDays(last, -7 * k - 3 + i), '19:00', t.arena, 'Spare ice');
    });
  });
  require('./lib/homedates').saveMatchups({ mode: 'all', all: 4, div: 4, other: 2 });
}

module.exports = { seedDemo, seedBlank, removeDemo, removalLines, isEmpty, ensureOfficials, ensureRecaps, ensureAwards, ensureHistory };

if (require.main === module) {
  const blank = process.argv.includes('--blank');
  const t0 = Date.now();
  if (process.argv.includes('--remove-demo')) {
    const r = removeDemo();
    for (const line of removalLines(r)) console.log(line);
    if (r) console.log('Restart the site to see it.');
  } else if (blank) {
    const r = seedBlank();
    console.log(`Blank league created. Admin login: ${r.email} / ${r.password}`);
  } else {
    const r = seedDemo();
    console.log(`Demo league seeded with ${r.games} games in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
    for (const [e, p, role] of r.users) console.log(`  ${role.padEnd(36)} ${e} / ${p}`);
  }
}
