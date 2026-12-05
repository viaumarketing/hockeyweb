'use strict';
// Stats engine: everything (standings, scoring, goalie numbers, team special teams)
// is derived from games + game events, so editing a game instantly re-flows everywhere.

const { all, get, getVersion, seasonVersion, resultsVersion } = require('../db');
const { getSettings } = require('./settings');
const { periodLengthSec, clockRemaining, mmss, periodLabel } = require('./format');
const penLib = require('./penalties');

const memoStore = new Map();
// A result kept until the data it comes from changes. v is that data's version: by default any
// change; seasonVersion(id) for a season's games; resultsVersion(id) for its final results (see
// inSeason in db.js). When there are too many, the ones used longest ago go.
const MEMO_MAX = 500;
function memo(key, fn, v = getVersion()) {
  const hit = memoStore.get(key);
  if (hit && hit.v === v) {
    memoStore.delete(key);
    memoStore.set(key, hit);
    return hit.data;
  }
  const data = fn();
  memoStore.delete(key);
  memoStore.set(key, { v, data });
  if (memoStore.size > MEMO_MAX) {
    for (const k of memoStore.keys()) { memoStore.delete(k); if (memoStore.size <= MEMO_MAX * 0.8) break; }
  }
  return data;
}

function teamsMap() {
  return memo('teams', () => {
    const rows = all(`SELECT t.*, d.name AS division_name, d.conference AS conference, d.sort_order AS division_sort
      FROM teams t LEFT JOIN divisions d ON d.id = t.division_id ORDER BY t.city, t.name`);
    return { rows, map: new Map(rows.map(r => [r.id, r])), bySlug: new Map(rows.map(r => [r.slug, r])) };
  });
}

function playersMap() {
  return memo('players', () => new Map(all('SELECT * FROM players').map(p => [p.id, p])));
}

// team:player -> roster entry for a season
function rosterIndex(seasonId) {
  return memo(`rosteridx:${seasonId}`, () => {
    const m = new Map();
    for (const r of all('SELECT * FROM roster WHERE season_id = ?', seasonId)) m.set(`${r.team_id}:${r.player_id}`, r);
    return m;
  }, seasonVersion(seasonId));
}

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    let a = m.get(k);
    if (!a) { a = []; m.set(k, a); }
    a.push(r);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Single game analysis: goals with running score + GWG, goalie TOI/SA/GA/decision,
// shots by period, power-play opportunities.
// ---------------------------------------------------------------------------
function tenureAt(ten, t) {
  let found = null;
  for (let i = 0; i < ten.length; i++) {
    const tn = ten[i];
    if (tn.st < t || (i === 0 && tn.st <= t)) found = tn; else break;
  }
  return found;
}
function goalieAtNonNull(ten, t) {
  const tn = tenureAt(ten, t);
  if (tn && tn.pid != null) return tn;
  const idx = tn ? ten.indexOf(tn) : ten.length;
  for (let i = idx - 1; i >= 0; i--) if (ten[i].pid != null) return ten[i];
  return ten.find(x => x.pid != null) || null;
}

function analyzeGame(g, events, shotRows, s, nowMs = Date.now()) {
  const H = g.home_team_id, A = g.away_team_id;
  const plen = p => periodLengthSec(p, g.game_type, s);
  const offset = p => { let t = 0; for (let i = 1; i < p; i++) t += plen(i); return t; };
  const absT = e => offset(e.period) + (e.elapsed || 0);

  let lastPeriod = 0;
  for (const e of events) lastPeriod = Math.max(lastPeriod, e.period);
  for (const r of shotRows) if (r.shots > 0) lastPeriod = Math.max(lastPeriod, r.period);
  if (g.status === 'live') lastPeriod = Math.max(lastPeriod, g.period);
  if (g.status === 'final') lastPeriod = Math.max(lastPeriod, g.final_type === 'OT' || g.final_type === 'SO' ? 4 : 3);

  const goals = events.filter(e => e.type === 'goal').map(e => ({ ...e, abs: absT(e) }))
    .sort((a, b) => a.abs - b.abs || a.id - b.id);

  let end = 0;
  if (g.status === 'final') {
    if (g.final_type === 'OT') {
      const lastG = goals[goals.length - 1];
      end = lastG && lastG.period >= 4 ? lastG.abs : offset(lastPeriod) + plen(lastPeriod);
    } else if (g.final_type === 'SO') {
      const p = Math.max(lastPeriod, 4);
      end = offset(p) + plen(p);
    } else {
      end = offset(3) + plen(3);
    }
  } else if (g.status === 'live' && g.period > 0) {
    const len = plen(g.period);
    if (g.intermission) end = offset(g.period) + len;
    else if (g.clock_mode === 'arena') {
      // timed on the arena clock: the game is known to have reached its latest event
      let last = 0;
      for (const e of events) if (e.period === g.period) last = Math.max(last, e.elapsed || 0);
      end = offset(g.period) + Math.min(len, last);
    } else {
      const rem = clockRemaining(g, nowMs);
      end = offset(g.period) + len - (rem == null ? len : Math.min(rem, len));
    }
  }

  // running score + score by period
  const scoreByPeriod = { [H]: {}, [A]: {} };
  let hs = 0, as = 0;
  for (const gl of goals) {
    if (gl.team_id === H) hs++; else as++;
    gl.homeScore = hs; gl.awayScore = as;
    const sp = scoreByPeriod[gl.team_id];
    if (sp) sp[gl.period] = (sp[gl.period] || 0) + 1;
  }

  // winner / GWG
  let winner = null, loser = null, decisionTime = null, gwgId = null;
  if (g.status === 'final' && g.home_score !== g.away_score) {
    winner = g.home_score > g.away_score ? H : A;
    loser = winner === H ? A : H;
    if (g.final_type === 'SO') {
      decisionTime = end;
    } else {
      const loserGoals = goals.filter(x => x.team_id === loser).length;
      const gw = goals.filter(x => x.team_id === winner)[loserGoals];
      if (gw) { gw.gwg = true; gwgId = gw.id; decisionTime = gw.abs; } else decisionTime = end;
    }
  }

  // shots
  const shots = { [H]: {}, [A]: {} };
  for (const r of shotRows) if (shots[r.team_id]) shots[r.team_id][r.period] = (shots[r.team_id][r.period] || 0) + r.shots;
  const shotTotals = {
    [H]: Object.values(shots[H]).reduce((a, b) => a + b, 0),
    [A]: Object.values(shots[A]).reduce((a, b) => a + b, 0),
  };

  // goalies
  const goalies = [];
  const tenures = {};
  for (const tid of [H, A]) {
    const opp = tid === H ? A : H;
    const changes = events.filter(e => e.type === 'goalie' && e.team_id === tid)
      .map(e => ({ pid: e.player_id, t: absT(e), id: e.id }))
      .sort((a, b) => a.t - b.t || a.id - b.id);
    const ten = changes.map((c, i) => {
      const next = changes[i + 1];
      const en = Math.max(c.t, next ? Math.min(next.t, Math.max(end, c.t)) : end);
      return { pid: c.pid, st: c.t, en };
    });
    tenures[tid] = ten;
    const oppGoals = goals.filter(x => x.team_id === opp);
    for (const gl of oppGoals) {
      const tn = tenureAt(ten, gl.abs);
      if ((tn && tn.pid == null) || gl.strength === 'EN') gl.emptyNet = true;
    }
    const real = ten.filter(x => x.pid != null);
    const distinct = new Set(real.map(x => x.pid));
    const per = new Map();
    for (const tn of real) {
      let rec = per.get(tn.pid);
      if (!rec) {
        rec = { player_id: tn.pid, team_id: tid, toi: 0, sa: 0, ga: 0, saFrac: 0, decision: null, so: 0 };
        per.set(tn.pid, rec);
      }
      rec.toi += Math.max(0, tn.en - tn.st);
      rec.ga += oppGoals.filter(x => !x.emptyNet && tenureAt(ten, x.abs) === tn).length;
      for (const [pStr, n] of Object.entries(shots[opp])) {
        const p = Number(pStr);
        const ps = offset(p);
        const pe = Math.min(ps + plen(p), Math.max(end, ps));
        if (pe <= ps) { if (tenureAt(ten, ps) === tn) rec.saFrac += n; continue; }
        const ov = Math.max(0, Math.min(tn.en, pe) - Math.max(tn.st, ps));
        rec.saFrac += n * ov / (pe - ps);
      }
    }
    const enGoals = oppGoals.filter(x => x.emptyNet).length;
    for (const rec of per.values()) {
      rec.sa = distinct.size === 1 ? Math.max(0, shotTotals[opp] - enGoals) : Math.round(rec.saFrac);
      rec.sa = Math.max(rec.sa, rec.ga);
      delete rec.saFrac;
      if (g.status === 'final' && distinct.size === 1 && oppGoals.length === 0) rec.so = 1;
      goalies.push(rec);
    }
  }
  if (decisionTime != null) {
    const w = goalieAtNonNull(tenures[winner] || [], decisionTime);
    const l = goalieAtNonNull(tenures[loser] || [], decisionTime);
    const wr = w && goalies.find(x => x.team_id === winner && x.player_id === w.pid);
    const lr = l && goalies.find(x => x.team_id === loser && x.player_id === l.pid);
    if (wr) wr.decision = 'W';
    if (lr) lr.decision = g.final_type === 'OT' ? 'OTL' : g.final_type === 'SO' ? 'SOL' : 'L';
  }

  // power-play opportunities (coincidental penalties cancel)
  const ppOpp = { [H]: 0, [A]: 0 };
  const buckets = new Map();
  for (const e of events) {
    if (e.type !== 'penalty' || !penLib.powerPlay(e)) continue;
    const k = `${e.period}:${e.elapsed}`;
    const b = buckets.get(k) || { [H]: 0, [A]: 0 };
    b[e.team_id] = (b[e.team_id] || 0) + 1;
    buckets.set(k, b);
  }
  for (const b of buckets.values()) {
    const d = (b[H] || 0) - (b[A] || 0);
    if (d > 0) ppOpp[A] += d; else if (d < 0) ppOpp[H] += -d;
  }

  return { goals, goalies, shots, shotTotals, scoreByPeriod, lastPeriod, ppOpp, winner, loser, gwgId, end, tenures };
}

// ---------------------------------------------------------------------------
// Season data
// ---------------------------------------------------------------------------
function seasonData(seasonId, gameType = 'regular') {
  return memo(`sd:${seasonId}:${gameType}`, () => {
    const s = getSettings();
    const games = all(`SELECT * FROM games WHERE season_id = ? AND game_type = ? AND status = 'final' ORDER BY date, time, id`, seasonId, gameType);
    const join = `JOIN games g ON g.id = x.game_id WHERE g.season_id = ? AND g.game_type = ? AND g.status = 'final'`;
    const evBy = groupBy(all(`SELECT x.* FROM game_events x ${join} ORDER BY x.period, x.elapsed, x.id`, seasonId, gameType), 'game_id');
    const shBy = groupBy(all(`SELECT x.* FROM game_shots x ${join}`, seasonId, gameType), 'game_id');
    const luBy = groupBy(all(`SELECT x.* FROM game_lineups x ${join}`, seasonId, gameType), 'game_id');
    const psBy = groupBy(all(`SELECT x.* FROM game_player_stats x ${join}`, seasonId, gameType), 'game_id');
    const oiBy = groupBy(all(`SELECT o.* FROM goal_onice o JOIN game_events x ON x.id = o.event_id ${join}`, seasonId, gameType), 'event_id');
    const analyses = new Map();
    for (const g of games) analyses.set(g.id, analyzeGame(g, evBy.get(g.id) || [], shBy.get(g.id) || [], s));
    return { games, evBy, shBy, luBy, psBy, oiBy, analyses };
  }, resultsVersion(seasonId));
}

function seasonTeamIds(seasonId) {
  return memo(`steams:${seasonId}`, () => {
    const ids = new Set();
    for (const r of all('SELECT DISTINCT home_team_id AS a, away_team_id AS b FROM games WHERE season_id = ?', seasonId)) { ids.add(r.a); ids.add(r.b); }
    for (const r of all('SELECT DISTINCT team_id FROM roster WHERE season_id = ?', seasonId)) ids.add(r.team_id);
    const cur = get('SELECT is_current FROM seasons WHERE id = ?', seasonId);
    if (cur && cur.is_current) for (const t of teamsMap().rows) if (t.active) ids.add(t.id);
    return ids;
  }, seasonVersion(seasonId));
}

// ---------------------------------------------------------------------------
// Standings
// ---------------------------------------------------------------------------
// What the league can rank teams by, in the order it chooses (Admin → Standings & Tiebreakers).
// Head-to-head criteria only count the games between the teams that are still tied.
const TIEBREAKERS = [
  { key: 'pts', field: 'pts', label: 'Points', col: 'PTS', val: r => r.pts },
  { key: 'pct', field: 'pct', label: 'Points percentage', col: 'P%', val: r => Math.round(r.pct * 1e6), show: r => r.pct.toFixed(3).replace(/^0/, '') },
  { key: 'gp', field: 'gp', label: 'Fewest games played', col: 'GP', val: r => -r.gp },
  { key: 'w', field: 'w', label: 'Wins', col: 'W', val: r => r.w },
  { key: 'rw', field: 'rw', label: 'Regulation wins', col: 'RW', val: r => r.rw },
  { key: 'row', field: 'row', label: 'Regulation + overtime wins', col: 'ROW', val: r => r.row },
  { key: 'h2h', label: 'Head-to-head points', col: 'H2H', h2h: true, val: (r, ids, H) => h2hSum(r, ids, H, 'pts') },
  { key: 'h2hgd', label: 'Head-to-head goal differential', col: 'H2H GD', h2h: true, val: (r, ids, H) => h2hSum(r, ids, H, 'gf') - h2hSum(r, ids, H, 'ga') },
  { key: 'diff', field: 'diff', label: 'Goal differential', col: 'DIFF', val: r => r.diff },
  { key: 'gf', field: 'gf', label: 'Goals for', col: 'GF', val: r => r.gf },
  { key: 'ga', field: 'ga', label: 'Fewest goals against', col: 'GA', val: r => -r.ga },
  { key: 'l', field: 'l', label: 'Fewest regulation losses', col: 'L', val: r => -r.l },
  { key: 'pim', field: 'pim', label: 'Fewest penalty minutes', col: 'PIM', val: r => -r.pim },
];
const TB = new Map(TIEBREAKERS.map(t => [t.key, t]));
const DEFAULT_TIEBREAKERS = ['pts', 'gp', 'rw', 'row', 'w', 'diff', 'gf'];

function h2hSum(r, ids, H, field) {
  let n = 0;
  for (const o of ids) if (o !== r.team.id) { const x = H.get(`${r.team.id}:${o}`); if (x) n += x[field]; }
  return n;
}

function tiebreakerKeys(s = getSettings()) {
  const keys = [];
  for (const k of String(s.tiebreakers || '').split(',').map(x => x.trim())) if (TB.has(k) && !keys.includes(k)) keys.push(k);
  return keys.length ? keys : DEFAULT_TIEBREAKERS;
}

// Rank teams one criterion at a time: teams still level move on to the next criterion,
// so head-to-head always compares just the teams that are tied. Name order is the last resort.
function rankRows(rows, keys, H) {
  const out = [];
  const byName = (a, b) => (a.team.city + a.team.name).localeCompare(b.team.city + b.team.name);
  const go = (list, i) => {
    if (list.length < 2) { out.push(...list); return; }
    if (i >= keys.length) { out.push(...[...list].sort(byName)); return; }
    const tb = TB.get(keys[i]);
    const ids = new Set(list.map(r => r.team.id));
    const v = new Map(list.map(r => [r, tb.val(r, ids, H)]));
    const sorted = [...list].sort((a, b) => v.get(b) - v.get(a) || byName(a, b));
    for (let j = 0; j < sorted.length;) {
      let k = j + 1;
      while (k < sorted.length && v.get(sorted[k]) === v.get(sorted[j])) k++;
      go(sorted.slice(j, k), i + 1);
      j = k;
    }
  };
  go(rows, 0);
  return out;
}

function standings(seasonId) {
  return memo(`standings:${seasonId}`, () => {
    const s = getSettings();
    const { rows: allTeams } = teamsMap();
    const ids = seasonTeamIds(seasonId);
    const teams = allTeams.filter(t => ids.has(t.id));
    const blankSide = () => ({ w: 0, l: 0, otl: 0, sol: 0, t: 0 });
    const rec = new Map(teams.map(t => [t.id, {
      team: t, gp: 0, w: 0, l: 0, otl: 0, sol: 0, t: 0, pts: 0, rw: 0, row: 0, gf: 0, ga: 0, pim: 0,
      home: blankSide(), away: blankSide(), seq: [],
    }]));
    const sd = seasonData(seasonId, 'regular');
    const H = new Map();   // "team:opponent" → points and goals in their games against each other
    const apply = (r, gf, ga, ft, side, opp) => {
      r.gp++; r.gf += gf; r.ga += ga;
      const sp = r[side];
      let res, pts = 0;
      if (gf > ga) {
        r.w++; sp.w++; pts = s.points_win; res = 'W';
        if (ft !== 'SO') { r.row++; if (ft !== 'OT') r.rw++; }
      } else if (gf < ga) {
        if (ft === 'OT') { r.otl++; sp.otl++; pts = s.points_otl; res = 'OTL'; }
        else if (ft === 'SO') { r.sol++; sp.sol++; pts = s.points_sol; res = 'SOL'; }
        else { r.l++; sp.l++; res = 'L'; }
      } else { r.t++; sp.t++; pts = s.points_tie; res = 'T'; }
      r.pts += pts;
      r.seq.push(res);
      const k = `${r.team.id}:${opp}`;
      const x = H.get(k) || { gp: 0, pts: 0, gf: 0, ga: 0 };
      x.gp++; x.pts += pts; x.gf += gf; x.ga += ga;
      H.set(k, x);
    };
    for (const g of sd.games) {
      const h = rec.get(g.home_team_id), a = rec.get(g.away_team_id);
      if (h) apply(h, g.home_score, g.away_score, g.final_type, 'home', g.away_team_id);
      if (a) apply(a, g.away_score, g.home_score, g.final_type, 'away', g.home_team_id);
      for (const e of sd.evBy.get(g.id) || []) if (e.type === 'penalty' && rec.has(e.team_id)) rec.get(e.team_id).pim += e.pim || 0;
    }
    const hasTies = [...rec.values()].some(r => r.t > 0);
    const recStr = o => hasTies ? `${o.w}-${o.l}-${o.t}-${o.otl + o.sol}` : `${o.w}-${o.l}-${o.otl}-${o.sol}`;
    const rows = [...rec.values()].map(r => {
      const last10 = r.seq.slice(-10);
      const l10 = { w: 0, l: 0, otl: 0, sol: 0, t: 0 };
      for (const x of last10) l10[x.toLowerCase()]++;
      let streak = '';
      if (r.seq.length) {
        const norm = x => (x === 'OTL' || x === 'SOL' ? 'OT' : x);
        const last = norm(r.seq[r.seq.length - 1]);
        let n = 0;
        for (let i = r.seq.length - 1; i >= 0 && norm(r.seq[i]) === last; i--) n++;
        streak = `${last}${n}`;
      }
      return {
        ...r, diff: r.gf - r.ga,
        pct: r.gp ? r.pts / (r.gp * (s.points_win || 1)) : 0,
        homeRec: recStr(r.home), awayRec: recStr(r.away), l10: recStr(l10), streak,
        seq: undefined,
      };
    });
    const keys = tiebreakerKeys(s);
    const ranked = rankRows(rows, keys, H);
    ranked.forEach((r, i) => { r.rank = i + 1; });

    // each division and conference is ranked on its own (head-to-head only looks inside the group)
    const groups = (keyFn, labelFn) => {
      const m = new Map();
      for (const r of ranked) {
        const k = keyFn(r.team);
        if (!m.has(k)) m.set(k, { key: k, name: labelFn(r.team), sort: r.team.division_sort ?? 99, rows: [] });
        const grp = m.get(k);
        grp.sort = Math.min(grp.sort, r.team.division_sort ?? 99);
        grp.rows.push(r);
      }
      for (const grp of m.values()) grp.rows = rankRows(grp.rows, keys, H);
      return [...m.values()].sort((a, b) => a.sort - b.sort || String(a.name).localeCompare(String(b.name)));
    };
    const byDivision = groups(t => t.division_id || 0, t => t.division_name || 'League');
    const byConference = groups(t => t.conference || '', t => t.conference || 'League');
    return {
      seasonId: Number(seasonId) || 0, rows: ranked, byDivision, byConference, hasTies, h2h: H, tiebreakers: keys.map(k => TB.get(k)), primary: keys[0],
      hasConferences: byConference.length > 1 && byConference.some(c => c.name !== 'League'),
    };
  }, resultsVersion(seasonId));
}

// ---------------------------------------------------------------------------
// Player stats
// ---------------------------------------------------------------------------
// Plus/minus counts even-strength, shorthanded and empty-net goals, never power-play goals or penalty shots.
function countsForPlusMinus(goal) {
  return goal.strength !== 'PP' && goal.strength !== 'PS';
}

// Games dressed by affiliate (AP) players, per team: Map "team:player" -> games
function apGameCounts(seasonId) {
  return memo(`apgames:${seasonId}`, () => {
    const m = new Map();
    for (const r of all(`SELECT r.team_id, r.player_id, COUNT(DISTINCT l.game_id) AS n FROM roster r
      JOIN game_lineups l ON l.player_id = r.player_id AND l.team_id = r.team_id
      JOIN games g ON g.id = l.game_id AND g.season_id = r.season_id AND g.status IN ('final', 'live')
      WHERE r.season_id = ? AND r.status = 'AP' GROUP BY r.team_id, r.player_id`, seasonId)) m.set(`${r.team_id}:${r.player_id}`, r.n);
    return m;
  }, seasonVersion(seasonId));
}

function skaterStats(seasonId, gameType = 'regular') {
  return memo(`skaters:${seasonId}:${gameType}`, () => {
    const sd = seasonData(seasonId, gameType);
    const players = playersMap();
    const { map: teams } = teamsMap();
    const ridx = rosterIndex(seasonId);
    const m = new Map();
    const R = (pid, tid) => {
      const k = `${pid}:${tid}`;
      let r = m.get(k);
      if (!r) { r = { player_id: pid, team_id: tid, games: new Set(), g: 0, a: 0, pim: 0, ppg: 0, ppa: 0, shg: 0, sha: 0, gwg: 0, pm: 0, sog: 0, toi: 0, toiGp: 0 }; m.set(k, r); }
      return r;
    };
    for (const g of sd.games) {
      const an = sd.analyses.get(g.id);
      for (const l of sd.luBy.get(g.id) || []) R(l.player_id, l.team_id).games.add(g.id);
      for (const gl of an.goals) {
        if (gl.player_id) {
          const r = R(gl.player_id, gl.team_id);
          r.g++; r.games.add(g.id);
          if (gl.strength === 'PP') r.ppg++;
          if (gl.strength === 'SH') r.shg++;
          if (gl.gwg) r.gwg++;
        }
        for (const aid of [gl.assist1_id, gl.assist2_id]) {
          if (!aid) continue;
          const r = R(aid, gl.team_id);
          r.a++; r.games.add(g.id);
          if (gl.strength === 'PP') r.ppa++;
          if (gl.strength === 'SH') r.sha++;
        }
        if (countsForPlusMinus(gl)) {
          for (const o of sd.oiBy.get(gl.id) || []) R(o.player_id, o.team_id).pm += o.team_id === gl.team_id ? 1 : -1;
        }
      }
      for (const e of sd.evBy.get(g.id) || []) {
        if (e.type === 'penalty' && e.player_id) {
          const r = R(e.player_id, e.team_id);
          r.pim += e.pim || 0; r.games.add(g.id);
        }
      }
      for (const ps of sd.psBy.get(g.id) || []) {
        const r = R(ps.player_id, ps.team_id);
        r.sog += ps.shots || 0;
        if (ps.toi != null) { r.toi += ps.toi; r.toiGp++; }
      }
    }
    const rows = [];
    for (const r of m.values()) {
      const p = players.get(r.player_id);
      const t = teams.get(r.team_id);
      if (!p || !t) continue;
      const gp = r.games.size;
      const ro = ridx.get(`${r.team_id}:${r.player_id}`);
      rows.push({
        player_id: r.player_id, team_id: r.team_id, player: p, team: t, number: ro ? ro.number : '',
        letter: ro ? ro.letter : null, rstatus: ro ? ro.status : null,
        pos: p.position, gp, g: r.g, a: r.a, pts: r.g + r.a, pim: r.pim, ppg: r.ppg, ppa: r.ppa, ppp: r.ppg + r.ppa,
        shg: r.shg, sha: r.sha, gwg: r.gwg, ptsPg: gp ? (r.g + r.a) / gp : 0,
        pm: r.pm, sog: r.sog, shp: r.sog ? r.g / r.sog : null, toi: r.toi, atoi: r.toiGp ? r.toi / r.toiGp : null,
      });
    }
    rows.sort((a, b) => b.pts - a.pts || b.g - a.g || a.gp - b.gp || a.player.last_name.localeCompare(b.player.last_name));
    return rows;
  }, resultsVersion(seasonId));
}

function goalieStats(seasonId, gameType = 'regular') {
  return memo(`goalies:${seasonId}:${gameType}`, () => {
    const s = getSettings();
    const sd = seasonData(seasonId, gameType);
    const players = playersMap();
    const { map: teams } = teamsMap();
    const ridx = rosterIndex(seasonId);
    const m = new Map();
    for (const g of sd.games) {
      for (const gr of sd.analyses.get(g.id).goalies) {
        const k = `${gr.player_id}:${gr.team_id}`;
        let r = m.get(k);
        if (!r) { r = { player_id: gr.player_id, team_id: gr.team_id, gp: 0, w: 0, l: 0, otl: 0, sol: 0, toi: 0, sa: 0, ga: 0, so: 0 }; m.set(k, r); }
        if (gr.toi > 0) r.gp++;
        r.toi += gr.toi; r.sa += gr.sa; r.ga += gr.ga; r.so += gr.so;
        if (gr.decision === 'W') r.w++;
        else if (gr.decision === 'L') r.l++;
        else if (gr.decision === 'OTL') r.otl++;
        else if (gr.decision === 'SOL') r.sol++;
      }
    }
    const gameLen = 3 * s.period_minutes * 60;
    const rows = [];
    for (const r of m.values()) {
      const p = players.get(r.player_id), t = teams.get(r.team_id);
      if (!p || !t) continue;
      const ro = ridx.get(`${r.team_id}:${r.player_id}`);
      rows.push({
        ...r, player: p, team: t, number: ro ? ro.number : '', letter: ro ? ro.letter : null, rstatus: ro ? ro.status : null, sv: r.sa - r.ga,
        svp: r.sa ? (r.sa - r.ga) / r.sa : null,
        gaa: r.toi ? (r.ga * gameLen) / r.toi : null,
        min: Math.round(r.toi / 60),
      });
    }
    rows.sort((a, b) => b.w - a.w || (a.gaa ?? 99) - (b.gaa ?? 99));
    return rows;
  }, resultsVersion(seasonId));
}

function teamStats(seasonId, gameType = 'regular') {
  return memo(`teamstats:${seasonId}:${gameType}`, () => {
    const sd = seasonData(seasonId, gameType);
    const { rows: allTeams } = teamsMap();
    const ids = seasonTeamIds(seasonId);
    const m = new Map(allTeams.filter(t => ids.has(t.id)).map(t => [t.id, {
      team: t, gp: 0, gf: 0, ga: 0, sf: 0, sa: 0, ppg: 0, ppo: 0, ppga: 0, tsh: 0, shg: 0, shga: 0, pim: 0,
    }]));
    for (const g of sd.games) {
      const an = sd.analyses.get(g.id);
      for (const [tid, opp] of [[g.home_team_id, g.away_team_id], [g.away_team_id, g.home_team_id]]) {
        const r = m.get(tid);
        if (!r) continue;
        r.gp++;
        r.gf += tid === g.home_team_id ? g.home_score : g.away_score;
        r.ga += tid === g.home_team_id ? g.away_score : g.home_score;
        r.sf += an.shotTotals[tid] || 0;
        r.sa += an.shotTotals[opp] || 0;
        r.ppo += an.ppOpp[tid] || 0;
        r.tsh += an.ppOpp[opp] || 0;
        for (const gl of an.goals) {
          if (gl.team_id === tid) { if (gl.strength === 'PP') r.ppg++; if (gl.strength === 'SH') r.shg++; }
          else { if (gl.strength === 'PP') r.ppga++; if (gl.strength === 'SH') r.shga++; }
        }
        for (const e of sd.evBy.get(g.id) || []) if (e.type === 'penalty' && e.team_id === tid) r.pim += e.pim || 0;
      }
    }
    const rows = [...m.values()].map(r => ({
      ...r,
      gfpg: r.gp ? r.gf / r.gp : 0, gapg: r.gp ? r.ga / r.gp : 0,
      sfpg: r.gp ? r.sf / r.gp : 0, sapg: r.gp ? r.sa / r.gp : 0,
      pppct: r.ppo ? r.ppg / r.ppo : null,
      pkpct: r.tsh ? 1 - r.ppga / r.tsh : null,
      pimpg: r.gp ? r.pim / r.gp : 0,
      shpct: r.sf ? r.gf / r.sf : null,
    }));
    rows.sort((a, b) => b.gfpg - a.gfpg);
    return rows;
  }, resultsVersion(seasonId));
}

function leaders(seasonId, n = 5, gameType = 'regular') {
  return memo(`leaders:${seasonId}:${n}:${gameType}`, () => {
    const sk = skaterStats(seasonId, gameType).filter(r => r.pos !== 'G' && r.gp > 0);
    const gs = goalieStats(seasonId, gameType);
    const maxGp = standings(seasonId).rows.reduce((m, r) => Math.max(m, r.gp), 0);
    const minGp = gameType === 'playoff' ? 1 : Math.max(1, Math.floor(maxGp * 0.3));
    const q = gs.filter(r => r.gp >= minGp);
    const top = (arr, cmp) => [...arr].sort(cmp).slice(0, n);
    const name = r => r.player.last_name;
    return {
      points: top(sk, (a, b) => b.pts - a.pts || b.g - a.g || a.gp - b.gp || name(a).localeCompare(name(b))),
      goals: top(sk, (a, b) => b.g - a.g || b.pts - a.pts || a.gp - b.gp),
      assists: top(sk, (a, b) => b.a - a.a || b.pts - a.pts || a.gp - b.gp),
      ppg: top(sk, (a, b) => b.ppg - a.ppg || b.g - a.g),
      pim: top(sk, (a, b) => b.pim - a.pim),
      gaa: top(q, (a, b) => (a.gaa ?? 99) - (b.gaa ?? 99)),
      svp: top(q, (a, b) => (b.svp ?? 0) - (a.svp ?? 0)),
      wins: top(gs, (a, b) => b.w - a.w || (a.gaa ?? 99) - (b.gaa ?? 99)),
      shutouts: top(gs.filter(r => r.so > 0), (a, b) => b.so - a.so || b.w - a.w),
      minGp,
    };
  }, resultsVersion(seasonId));
}

// ---------------------------------------------------------------------------
// Game centre detail
// ---------------------------------------------------------------------------
function gameDetail(gameId) {
  const g = get('SELECT * FROM games WHERE id = ?', gameId);
  if (!g) return null;
  const s = getSettings();
  const { map: teams } = teamsMap();
  const players = playersMap();
  const ridx = rosterIndex(g.season_id);
  const events = all('SELECT * FROM game_events WHERE game_id = ? ORDER BY period, elapsed, id', gameId);
  const shotRows = all('SELECT * FROM game_shots WHERE game_id = ?', gameId);
  const lineupRows = all('SELECT * FROM game_lineups WHERE game_id = ?', gameId);
  const an = analyzeGame(g, events, shotRows, s);
  const home = teams.get(g.home_team_id), away = teams.get(g.away_team_id);
  const teamOf = id => (id === g.home_team_id ? home : away);

  const pInfo = (pid, tid) => {
    if (!pid) return null;
    const p = players.get(pid);
    if (!p) return null;
    const ro = ridx.get(`${tid}:${pid}`);
    return { id: pid, first: p.first_name, last: p.last_name, name: `${p.first_name} ${p.last_name}`, short: `${p.first_name.charAt(0)}. ${p.last_name}`, number: ro ? ro.number : '', pos: p.position, letter: ro ? ro.letter : null, rstatus: ro ? ro.status : null };
  };

  // season-to-date goal/assist totals at time of each goal (for "(5)" style counts)
  const seasonTotals = memoGoalCounts(g);

  const goals = an.goals.map(gl => ({
    ...gl, team: teamOf(gl.team_id), periodLabel: periodLabel(gl.period, g.game_type), time: mmss(gl.elapsed),
    scorer: pInfo(gl.player_id, gl.team_id), a1: pInfo(gl.assist1_id, gl.team_id), a2: pInfo(gl.assist2_id, gl.team_id),
    counts: seasonTotals.get(gl.id) || {},
  }));
  const penalties = events.filter(e => e.type === 'penalty').map(e => ({
    ...e, team: teamOf(e.team_id), periodLabel: periodLabel(e.period, g.game_type), time: mmss(e.elapsed), player: pInfo(e.player_id, e.team_id),
    servedBy: e.served_by_id ? pInfo(e.served_by_id, e.team_id) : null,
    lengthNote: penLib.lengthNote(e), review: penLib.needsReview(e),
  }));
  const goalieChanges = events.filter(e => e.type === 'goalie').map(e => ({
    ...e, team: teamOf(e.team_id), periodLabel: periodLabel(e.period, g.game_type), time: mmss(e.elapsed), player: pInfo(e.player_id, e.team_id),
  }));
  const goalies = an.goalies.map(r => ({
    ...r, team: teamOf(r.team_id), player: pInfo(r.player_id, r.team_id),
    sv: r.sa - r.ga, svp: r.sa ? (r.sa - r.ga) / r.sa : null, toiText: mmss(r.toi),
  }));

  // per-player game lines
  const line = new Map();
  const L = (pid, tid) => { const k = pid; if (!line.has(k)) line.set(k, { pid, tid, g: 0, a: 0, pim: 0, pm: 0, sog: null, toi: null }); return line.get(k); };
  for (const l of lineupRows) L(l.player_id, l.team_id);
  const onIce = groupBy(all('SELECT o.* FROM goal_onice o JOIN game_events e ON e.id = o.event_id WHERE e.game_id = ?', gameId), 'event_id');
  for (const gl of an.goals) {
    if (gl.player_id) L(gl.player_id, gl.team_id).g++;
    if (gl.assist1_id) L(gl.assist1_id, gl.team_id).a++;
    if (gl.assist2_id) L(gl.assist2_id, gl.team_id).a++;
    if (countsForPlusMinus(gl)) for (const o of onIce.get(gl.id) || []) L(o.player_id, o.team_id).pm += o.team_id === gl.team_id ? 1 : -1;
  }
  for (const e of events) if (e.type === 'penalty' && e.player_id) L(e.player_id, e.team_id).pim += e.pim || 0;
  const pstats = all('SELECT * FROM game_player_stats WHERE game_id = ?', gameId);
  for (const ps of pstats) { const r = L(ps.player_id, ps.team_id); r.sog = ps.shots; r.toi = ps.toi; }
  const hasPlusMinus = onIce.size > 0;
  const hasPlayerShots = pstats.some(x => x.shots != null);
  const hasToi = pstats.some(x => x.toi != null);
  const posOrder = { C: 0, LW: 0, RW: 0, F: 0, D: 1, G: 2 };
  const lineups = { [g.home_team_id]: [], [g.away_team_id]: [] };
  for (const r of line.values()) {
    const info = pInfo(r.pid, r.tid);
    if (!info || !lineups[r.tid]) continue;
    lineups[r.tid].push({ ...info, g: r.g, a: r.a, pts: r.g + r.a, pim: r.pim, pm: r.pm, sog: r.sog, toi: r.toi });
  }
  for (const k of Object.keys(lineups)) {
    lineups[k].sort((a, b) => (posOrder[a.pos] ?? 0) - (posOrder[b.pos] ?? 0) || (parseInt(a.number) || 99) - (parseInt(b.number) || 99));
  }

  const periods = [];
  const maxP = Math.max(3, an.lastPeriod);
  for (let p = 1; p <= maxP; p++) periods.push({ n: p, label: periodLabel(p, g.game_type) });
  const summaryPeriods = g.status === 'live' ? periods.filter(p => p.n <= Math.max(1, g.period)) : periods;

  const stars = [g.star1_id, g.star2_id, g.star3_id].map(pid => {
    if (!pid) return null;
    const lu = lineupRows.find(l => l.player_id === pid);
    const ev = events.find(e => e.player_id === pid || e.assist1_id === pid || e.assist2_id === pid);
    const tid = lu ? lu.team_id : ev ? ev.team_id : null;
    const info = pInfo(pid, tid);
    if (!info) return null;
    const ln = line.get(pid);
    return { ...info, team: tid ? teamOf(tid) : null, line: ln ? { g: ln.g, a: ln.a } : null };
  });

  return {
    game: g, home, away, goals, penalties, goalieChanges, goalies, periods, summaryPeriods, stars,
    shots: an.shots, shotTotals: an.shotTotals, scoreByPeriod: an.scoreByPeriod,
    ppOpp: an.ppOpp, lineups, hasLineups: lineupRows.length > 0, analysis: an, hasPlusMinus, hasPlayerShots, hasToi,
    hasSO: g.final_type === 'SO',
  };
}

// Season-to-date goal / assist counts at the moment of each goal in a game.
function memoGoalCounts(g) {
  return memo(`goalcounts:${g.id}:${g.season_id}`, () => {
    const out = new Map();
    const rows = all(`SELECT e.id, e.player_id, e.assist1_id, e.assist2_id, g.date, g.time, g.id AS gid, e.period, e.elapsed
      FROM game_events e JOIN games g ON g.id = e.game_id
      WHERE g.season_id = ? AND g.game_type = ? AND e.type = 'goal' AND (g.date < ? OR g.id = ?)
      ORDER BY g.date, g.time, g.id, e.period, e.elapsed, e.id`, g.season_id, g.game_type, g.date, g.id);
    const gc = new Map(), ac = new Map();
    for (const r of rows) {
      const c = {};
      if (r.player_id) { gc.set(r.player_id, (gc.get(r.player_id) || 0) + 1); c.g = gc.get(r.player_id); }
      if (r.assist1_id) { ac.set(r.assist1_id, (ac.get(r.assist1_id) || 0) + 1); c.a1 = ac.get(r.assist1_id); }
      if (r.assist2_id) { ac.set(r.assist2_id, (ac.get(r.assist2_id) || 0) + 1); c.a2 = ac.get(r.assist2_id); }
      if (r.gid === g.id) out.set(r.id, c);
    }
    return out;
  }, seasonVersion(g.season_id));
}

// ---------------------------------------------------------------------------
// Schedules, head-to-head, players, playoffs
// ---------------------------------------------------------------------------
function decorateGames(rows) {
  const { map: teams } = teamsMap();
  const bestOf = rows.some(g => g.series_id) ? memo('seriesBestOf', () => new Map(all('SELECT id, best_of FROM playoff_series').map(r => [r.id, r.best_of]))) : null;
  return rows.map(g => {
    const x = { ...g, home: teams.get(g.home_team_id), away: teams.get(g.away_team_id) };
    // a playoff game the series may not need: "G5 · if necessary"
    if (g.series_id && g.status === 'scheduled' && bestOf.has(g.series_id)) x.ifNecessary = (parseInt(String(g.game_number || '').replace(/\D/g, ''), 10) || 0) > Math.ceil(bestOf.get(g.series_id) / 2);
    return x;
  });
}

// Playoff games a series didn't need (cancelled automatically) are left out unless asked for.
function scheduleFor(seasonId, { teamId, gameType, from, to, status, withUnneeded } = {}) {
  const where = ['season_id = ?'];
  if (!withUnneeded) where.push('auto_cancelled = 0');
  const p = [seasonId];
  if (teamId) { where.push('(home_team_id = ? OR away_team_id = ?)'); p.push(teamId, teamId); }
  if (gameType) { where.push('game_type = ?'); p.push(gameType); }
  if (from) { where.push('date >= ?'); p.push(from); }
  if (to) { where.push('date <= ?'); p.push(to); }
  if (status) { where.push('status = ?'); p.push(status); }
  return decorateGames(all(`SELECT * FROM games WHERE ${where.join(' AND ')} ORDER BY date, time, id`, ...p));
}

function shotTotalsFor(gameIds) {
  if (!gameIds.length) return new Map();
  const rows = all(`SELECT game_id, team_id, SUM(shots) AS n FROM game_shots WHERE game_id IN (${gameIds.map(() => '?').join(',')}) GROUP BY game_id, team_id`, ...gameIds);
  const m = new Map();
  for (const r of rows) m.set(`${r.game_id}:${r.team_id}`, r.n);
  return m;
}

function headToHead(seasonId, t1, t2) {
  const games = decorateGames(all(`SELECT * FROM games WHERE season_id = ? AND auto_cancelled = 0 AND ((home_team_id = ? AND away_team_id = ?) OR (home_team_id = ? AND away_team_id = ?)) ORDER BY date, time`, seasonId, t1, t2, t2, t1));
  const rec = { [t1]: 0, [t2]: 0 };
  for (const g of games) if (g.status === 'final' && g.home_score !== g.away_score) rec[g.home_score > g.away_score ? g.home_team_id : g.away_team_id]++;
  return { games, rec };
}

function playerSeasons(playerId) {
  return all(`SELECT r.*, s.name AS season_name, s.start_date, s.is_current FROM roster r JOIN seasons s ON s.id = r.season_id
    WHERE r.player_id = ? ORDER BY s.start_date DESC, s.id DESC, CASE WHEN r.status IN ('traded', 'released') THEN 1 ELSE 0 END, r.id DESC`, playerId);
}

function playerGameLog(playerId, seasonId, gameType = 'regular') {
  const sd = seasonData(seasonId, gameType);
  const { map: teams } = teamsMap();
  const log = [];
  for (const g of sd.games) {
    const lu = (sd.luBy.get(g.id) || []).find(l => l.player_id === playerId);
    const evs = sd.evBy.get(g.id) || [];
    const an = sd.analyses.get(g.id);
    const involved = lu || evs.some(e => e.player_id === playerId || e.assist1_id === playerId || e.assist2_id === playerId);
    if (!involved) continue;
    let tid = lu ? lu.team_id : (evs.find(e => e.player_id === playerId || e.assist1_id === playerId || e.assist2_id === playerId) || {}).team_id;
    const goalie = an.goalies.find(x => x.player_id === playerId);
    if (goalie) tid = goalie.team_id;
    const opp = tid === g.home_team_id ? g.away_team_id : g.home_team_id;
    const gf = tid === g.home_team_id ? g.home_score : g.away_score;
    const ga = tid === g.home_team_id ? g.away_score : g.home_score;
    let gl = 0, a = 0, pim = 0, pm = 0;
    for (const x of an.goals) {
      if (x.player_id === playerId) gl++;
      if (x.assist1_id === playerId || x.assist2_id === playerId) a++;
      if (countsForPlusMinus(x)) for (const o of sd.oiBy.get(x.id) || []) if (o.player_id === playerId) pm += o.team_id === x.team_id ? 1 : -1;
    }
    for (const e of evs) if (e.type === 'penalty' && e.player_id === playerId) pim += e.pim || 0;
    const ps = (sd.psBy.get(g.id) || []).find(x => x.player_id === playerId) || {};
    log.push({
      game: g, home: tid === g.home_team_id, opp: teams.get(opp), team: teams.get(tid),
      result: `${gf > ga ? 'W' : gf < ga ? (g.final_type === 'REG' || !g.final_type ? 'L' : g.final_type === 'OT' ? 'OTL' : 'SOL') : 'T'} ${gf}-${ga}${g.final_type && g.final_type !== 'REG' ? ' ' + g.final_type : ''}`,
      g: gl, a, pts: gl + a, pim, pm, sog: ps.shots ?? null, toi: ps.toi ?? null, goalie: goalie ? { ...goalie, svp: goalie.sa ? (goalie.sa - goalie.ga) / goalie.sa : null } : null,
    });
  }
  return log.reverse();
}

function playoffSeries(seasonId) {
  return memo(`playoffs:${seasonId}`, () => {
    const games = scheduleFor(seasonId, { gameType: 'playoff' });
    const series = new Map();
    for (const g of games) {
      const pair = [g.home_team_id, g.away_team_id].sort((a, b) => a - b);
      const key = `${g.series_label || 'Playoffs'}|${pair.join('-')}`;
      if (!series.has(key)) {
        series.set(key, { label: g.series_label || 'Playoffs', teamA: g.home, teamB: g.away, wins: { [g.home_team_id]: 0, [g.away_team_id]: 0 }, games: [], first: g.date });
      }
      const sr = series.get(key);
      sr.games.push(g);
      if (g.status === 'final' && g.home_score !== g.away_score) sr.wins[g.home_score > g.away_score ? g.home_team_id : g.away_team_id]++;
    }
    const rounds = new Map();
    for (const sr of series.values()) {
      if (!rounds.has(sr.label)) rounds.set(sr.label, { label: sr.label, first: sr.first, series: [] });
      const rd = rounds.get(sr.label);
      rd.series.push(sr);
      if (sr.first < rd.first) rd.first = sr.first;
    }
    return [...rounds.values()].sort((a, b) => a.first.localeCompare(b.first));
  }, seasonVersion(seasonId));
}

function teamRoster(seasonId, teamId) {
  return all(`SELECT r.id AS roster_id, r.number, r.status, r.letter, p.* FROM roster r JOIN players p ON p.id = r.player_id
    WHERE r.season_id = ? AND r.team_id = ? ORDER BY CASE p.position WHEN 'G' THEN 2 WHEN 'D' THEN 1 ELSE 0 END, CAST(r.number AS INTEGER), p.last_name`, seasonId, teamId);
}

module.exports = {
  memo, teamsMap, playersMap, rosterIndex, analyzeGame, seasonData, standings, skaterStats, goalieStats,
  teamStats, leaders, gameDetail, scheduleFor, decorateGames, shotTotalsFor, headToHead, playerSeasons,
  playerGameLog, playoffSeries, teamRoster, seasonTeamIds, apGameCounts, countsForPlusMinus,
  TIEBREAKERS, DEFAULT_TIEBREAKERS, tiebreakerKeys, rankRows,
};
