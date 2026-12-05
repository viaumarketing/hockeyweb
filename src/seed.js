'use strict';
// Demo data seeder: builds a complete fictional league (two seasons, simulated games with
// full play-by-play, a live game in progress, news, sponsors and user accounts).
// Usage: node src/seed.js --demo | --blank

const { db, all, get, run, tx, insert } = require('./db');
const { setSettings } = require('./lib/settings');
const { hashPassword } = require('./lib/auth');
const { addDays, dayOfWeek, todayISO, slugify, periodLengthSec } = require('./lib/format');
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
function wipe() {
  db.exec('PRAGMA foreign_keys = OFF');
  for (const t of ['penalty_reviews', 'suspension_moves', 'suspensions', 'trade_items', 'trade_teams', 'trades', 'draft_picks', 'draft_prospects', 'draft_order', 'drafts', 'list_entries', 'player_lists',
    'goal_onice', 'game_player_stats', 'sessions', 'users', 'sponsors', 'news', 'game_lineups', 'game_shots', 'game_events', 'games', 'staff', 'roster', 'players', 'teams', 'divisions', 'seasons', 'settings']) {
    db.exec(`DELETE FROM ${t}`);
  }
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
    setSettings({ league_name: 'My Junior Hockey League', league_short: 'JHL' });
    const today = todayISO('America/Toronto');
    const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 8 ? 1 : 0);
    insert('seasons', { name: `${y}-${String(y + 1).slice(2)}`, start_date: `${y}-09-01`, end_date: `${y + 1}-04-30`, is_current: 1 });
    insert('divisions', { name: 'League', sort_order: 1 });
    createUser(email, 'League Admin', password, 'admin');
  });
  return { email, password };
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

    // previous season playoffs: top 4 per division, best-of-5 division semis/finals, best-of-7 final
    const prevStand = {};
    for (const tid of teamIds) prevStand[tid] = { pts: 0, gd: 0 };
    for (const r of all("SELECT * FROM games WHERE season_id = ? AND game_type = 'regular'", prevId)) {
      const hw = r.home_score > r.away_score;
      const w = hw ? r.home_team_id : r.away_team_id, l = hw ? r.away_team_id : r.home_team_id;
      prevStand[w].pts += 2; if (r.final_type !== 'REG') prevStand[l].pts += 1;
      prevStand[r.home_team_id].gd += r.home_score - r.away_score; prevStand[r.away_team_id].gd += r.away_score - r.home_score;
    }
    const lastRegDate = prevGames[prevGames.length - 1].date;
    let pDate = addDays(lastRegDate, 5);
    const playSeries = (label, high, low, bestOf) => {
      const need = Math.ceil(bestOf / 2);
      let wh = 0, wl = 0, gnum = 0, d = pDate;
      while (wh < need && wl < need) {
        gnum++;
        const homeIsHigh = [1, 2, 5, 7].includes(gnum);
        const home = homeIsHigh ? high : low, away = homeIsHigh ? low : high;
        const venue = TEAMS[teamIds.indexOf(home)][6];
        const id = insert('games', { season_id: prevId, game_type: 'playoff', series_label: label, game_number: `G${gnum}`, date: d, time: '19:30', home_team_id: home, away_team_id: away, venue });
        const g = { id, game_type: 'playoff', home_team_id: home, away_team_id: away };
        const sim = simulateGame(ctxPrev, g);
        storeGame(ctxPrev, g, sim);
        if ((sim.hs > sim.as) === (home === high)) wh++; else wl++;
        d = addDays(d, 2);
      }
      return { winner: wh > wl ? high : low, end: d };
    };
    const ranked = div => teamIds.filter(t => TEAMS[teamIds.indexOf(t)][5] === div).sort((a, b) => prevStand[b].pts - prevStand[a].pts || prevStand[b].gd - prevStand[a].gd);
    const d0 = ranked(0), d1 = ranked(1);
    const s1 = playSeries('Division Semi-Finals', d0[0], d0[3], 5);
    const s2 = playSeries('Division Semi-Finals', d0[1], d0[2], 5);
    const s3 = playSeries('Division Semi-Finals', d1[0], d1[3], 5);
    const s4 = playSeries('Division Semi-Finals', d1[1], d1[2], 5);
    pDate = [s1, s2, s3, s4].reduce((m, s) => (s.end > m ? s.end : m), pDate);
    pDate = addDays(pDate, 2);
    const order = t => teamIds.indexOf(t);
    const seedSort = (a, b) => prevStand[b].pts - prevStand[a].pts || order(a) - order(b);
    const [h1, l1] = [s1.winner, s2.winner].sort(seedSort);
    const [h2, l2] = [s3.winner, s4.winner].sort(seedSort);
    const f1 = playSeries('Division Finals', h1, l1, 7);
    const f2 = playSeries('Division Finals', h2, l2, 7);
    pDate = addDays(f1.end > f2.end ? f1.end : f2.end, 2);
    const [fh, fl] = [f1.winner, f2.winner].sort(seedSort);
    const champ = playSeries('League Final', fh, fl, 7);
    out.champion = champ.winner;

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
    out.users = [[adminEmail, adminPw, 'admin'], ['scorekeeper@example.com', 'score123', 'scorekeeper'], ['manager@example.com', 'team123', 'team manager (Stonebridge Stallions)']];
    out.games = prevGames.length + curGames.length;
  });
  return out;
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

function isEmpty() {
  return !get('SELECT id FROM seasons LIMIT 1');
}

module.exports = { seedDemo, seedBlank, isEmpty };

if (require.main === module) {
  const blank = process.argv.includes('--blank');
  const t0 = Date.now();
  if (blank) {
    const r = seedBlank();
    console.log(`Blank league created. Admin login: ${r.email} / ${r.password}`);
  } else {
    const r = seedDemo();
    console.log(`Demo league seeded with ${r.games} games in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
    for (const [e, p, role] of r.users) console.log(`  ${role.padEnd(36)} ${e} / ${p}`);
  }
}
