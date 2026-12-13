// Making a season's schedule. Pure functions: the office's schedule builder feeds them teams,
// dates and games already on the schedule, previews what they return, and saves it.
//
//  generateNights()   League game nights: round-robin rounds (circle method) spread over the
//                     chosen weekdays between two dates.
//  fromHomeDates()    Each team's booked home ice: picks a visitor for every home date so each
//                     pair meets the required number of times at each team's rink.
//
// Matchups say how many times teams meet: { mode: 'all', all: 4 } (everyone the same) or
// { mode: 'division', div: 4, other: 2 } (division rivals 4 times, everyone else 2). Games
// against an opponent are split evenly home and away; with an odd number the extra game goes to
// whichever team needs it to keep its home and away games balanced (or has the home date for it).
import { addDays, dayOfWeek, parseDay } from '@/lib/dates';

export interface Matchups {
  mode: 'all' | 'division';
  /** division rivals meet this many times */
  div: number;
  /** teams in other divisions */
  other: number;
  /** everyone (mode all) */
  all: number;
}

export interface GenTeam {
  id: number;
  divisionId: number | null;
  abbr?: string;
  name?: string;
}

export interface GenGame {
  date: string;
  time: string | null;
  homeTeamId: number;
  awayTeamId: number;
  venueId?: number | null;
  venueName?: string | null;
  homeDateId?: number;
  /** a home date that already had its opponent chosen */
  fixed?: boolean;
}

export const MATCHUP_DEFAULT: Matchups = { mode: 'division', div: 4, other: 2, all: 4 };

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function shuffle<T>(a: T[], rand: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function normalizeMatchups(m: Partial<Record<keyof Matchups, unknown>> | null | undefined): Matchups {
  const x = { ...MATCHUP_DEFAULT, ...(m || {}) };
  const n = (v: unknown, d: number) => {
    const r = Math.round(Number(v));
    return v === '' || v == null || !Number.isFinite(r) ? d : Math.max(0, Math.min(12, r));
  };
  return { mode: x.mode === 'all' ? 'all' : 'division', div: n(x.div, 4), other: n(x.other, 2), all: n(x.all, 4) };
}

const sameDivision = (a: GenTeam, b: GenTeam) => a.divisionId != null && a.divisionId === b.divisionId;

export function gamesBetween(m: Matchups, a: GenTeam, b: GenTeam): number {
  if (m.mode === 'all') return m.all;
  return sameDivision(a, b) ? m.div : m.other;
}

export interface TeamNeed {
  games: number;
  homeMin: number;
  homeMax: number;
  home: number;
}

/** Per team: games in the season and home games (a range when some matchups are odd). */
export function teamNeeds(teams: GenTeam[], matchups: Matchups): Map<number, TeamNeed> {
  const m = normalizeMatchups(matchups);
  const out = new Map<number, TeamNeed>();
  for (const t of teams) {
    let games = 0;
    let lo = 0;
    let hi = 0;
    for (const o of teams) {
      if (o.id === t.id) continue;
      const n = gamesBetween(m, t, o);
      games += n;
      lo += Math.floor(n / 2);
      hi += Math.ceil(n / 2);
    }
    out.set(t.id, { games, homeMin: lo, homeMax: hi, home: Math.round(games / 2) });
  }
  return out;
}

/** "2 home and 2 away", "1 or 2 at home" */
export function splitText(n: number): string {
  if (!n) return 'no games';
  return n % 2 ? `${Math.floor(n / 2)} or ${Math.ceil(n / 2)} at home` : `${n / 2} home and ${n / 2} away`;
}

// ------------------------------------------------------------------------------------------
// League game nights
// ------------------------------------------------------------------------------------------

type Pair = { home: number; away: number };

/** Every team plays every other once (circle method), home and away alternating. */
export function roundRobin(teamIds: number[]): Pair[][] {
  const t: (number | null)[] = [...teamIds];
  if (t.length % 2) t.push(null);
  const n = t.length;
  const rounds: Pair[][] = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs: Pair[] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = t[i];
      const b = t[n - 1 - i];
      if (a == null || b == null) continue;
      const flip = i === 0 ? r % 2 === 1 : i % 2 === 1;
      pairs.push(flip ? { home: b, away: a } : { home: a, away: b });
    }
    rounds.push(pairs);
    t.splice(1, 0, t.pop()!);
  }
  return rounds;
}

// rounds without shared teams go together, so a partial round doesn't waste a night
function compact(rounds: Pair[][]): Pair[][] {
  const out: Pair[][] = [];
  for (const r of rounds) {
    const ids = new Set(r.flatMap(p => [p.home, p.away]));
    const fit = out.find(o => !o.some(p => ids.has(p.home) || ids.has(p.away)));
    if (fit) fit.push(...r);
    else out.push([...r]);
  }
  return out;
}

// spread the rounds of b evenly through a
function interleave(a: Pair[][], b: Pair[][]): Pair[][] {
  if (!b.length) return a;
  if (!a.length) return b;
  const total = a.length + b.length;
  const out: Pair[][] = [];
  let ia = 0;
  let ib = 0;
  for (let k = 0; k < total; k++) {
    if (ib < b.length && (ia >= a.length || ((ib + 0.5) * total) / b.length <= k + 1)) out.push(b[ib++]);
    else out.push(a[ia++]);
  }
  return out;
}

// Home and away: each pair alternates rinks; with an odd number of meetings the first (extra)
// home game goes to the team with fewer home games so far.
function orient(rounds: Pair[][], rand: () => number): Pair[][] {
  const key = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const n = new Map<string, number>();
  for (const r of rounds) for (const p of r) n.set(key(p.home, p.away), (n.get(key(p.home, p.away)) || 0) + 1);
  const homeSoFar = new Map<number, number>();
  const first = new Map<string, number>();
  const odd: [string, number, number][] = [];
  for (const [k, c] of n) {
    const [a, b] = k.split(':').map(Number);
    for (const t of [a, b]) homeSoFar.set(t, (homeSoFar.get(t) || 0) + Math.floor(c / 2));
    if (c % 2) odd.push([k, a, b]);
    else first.set(k, rand() < 0.5 ? a : b);
  }
  for (const [k, a, b] of shuffle(odd, rand)) {
    const ha = homeSoFar.get(a)!;
    const hb = homeSoFar.get(b)!;
    const host = ha < hb ? a : hb < ha ? b : rand() < 0.5 ? a : b;
    homeSoFar.set(host, homeSoFar.get(host)! + 1);
    first.set(k, host);
  }
  // hand extra home games from busier teams to their opponents until nothing improves
  for (let pass = 0, changed = true; changed && pass < 50; pass++) {
    changed = false;
    for (const [k, a, b] of odd) {
      const host = first.get(k)!;
      const o = host === a ? b : a;
      if (homeSoFar.get(host)! - homeSoFar.get(o)! >= 2) {
        first.set(k, o);
        homeSoFar.set(host, homeSoFar.get(host)! - 1);
        homeSoFar.set(o, homeSoFar.get(o)! + 1);
        changed = true;
      }
    }
  }
  const seen = new Map<string, number>();
  return rounds.map(r => r.map(p => {
    const k = key(p.home, p.away);
    const i = seen.get(k) || 0;
    seen.set(k, i + 1);
    const f = first.get(k)!;
    const o = f === p.home ? p.away : p.home;
    return i % 2 ? { home: o, away: f } : { home: f, away: o };
  }));
}

function nightRounds(teams: GenTeam[], m: Matchups, rand: () => number): Pair[][] {
  const ids = teams.map(t => t.id);
  const byId = new Map(teams.map(t => [t.id, t]));
  const base = roundRobin(ids);
  const cycles = (times: number, rounds: Pair[][]) => {
    const out: Pair[][] = [];
    for (let k = 0; k < times; k++) for (const i of shuffle(rounds.map((_, j) => j), rand)) out.push(rounds[i]);
    return out;
  };
  let main: Pair[][] = [];
  let extra: Pair[][] = [];
  if (m.mode === 'all') main = cycles(m.all, base);
  else {
    main = cycles(Math.min(m.div, m.other), base);
    if (m.div > m.other) {
      const groups = new Map<number, number[]>();
      for (const t of teams) if (t.divisionId != null) groups.set(t.divisionId, [...(groups.get(t.divisionId) || []), t.id]);
      const rr = [...groups.values()].filter(g => g.length > 1).map(g => roundRobin(g));
      const len = Math.max(0, ...rr.map(r => r.length));
      const merged: Pair[][] = [];
      for (let k = 0; k < len; k++) merged.push(rr.flatMap(r => r[k] || []));
      extra = cycles(m.div - m.other, merged.filter(r => r.length));
    } else if (m.other > m.div) {
      const cross = compact(base.map(r => r.filter(p => !sameDivision(byId.get(p.home)!, byId.get(p.away)!))).filter(r => r.length));
      extra = cycles(m.other - m.div, cross);
    }
  }
  return orient(interleave(main, extra), rand);
}

export interface NightsInput {
  teams: GenTeam[];
  matchups: Matchups;
  startDate: string;
  /** games are spread evenly up to this date */
  endDate?: string | null;
  /** weekdays (0 = Sunday) */
  days: number[];
  /** puck drop per weekday */
  times: Record<number, string>;
  /** dates to skip (holidays) */
  skip?: string[];
  seed?: number;
}

export interface NightsResult {
  games: GenGame[];
  /** games that didn't fit in the dates */
  unscheduled: number;
  rounds: number;
  datesAvailable: number;
  error?: string;
}

/** League game nights. */
export function generateNights(o: NightsInput): NightsResult {
  const empty = (error: string, unscheduled = 0): NightsResult => ({ games: [], unscheduled, rounds: 0, datesAvailable: 0, error });
  if (o.teams.length < 2) return empty('Select at least two teams.');
  const m = normalizeMatchups(o.matchups);
  const rand = rng(o.seed || 7);
  const rounds = nightRounds(o.teams, m, rand);
  if (!rounds.length) return empty('The matchups add up to no games.');
  const skip = new Set((o.skip || []).map(s => s.trim()).filter(Boolean));
  const days = new Set(o.days.map(Number));
  if (!days.size) return empty('Pick at least one game day.', rounds.length);
  if (!o.startDate) return empty('Choose the first game date.', rounds.length);
  if (o.endDate && o.endDate < o.startDate) return empty('The last date is before the first.', rounds.length);
  const dates: string[] = [];
  const limit = o.endDate || addDays(o.startDate, 366);
  for (let d = o.startDate; d <= limit && dates.length < 2000; d = addDays(d, 1)) {
    if (days.has(dayOfWeek(d)) && !skip.has(d)) dates.push(d);
  }
  const chosen = o.endDate && dates.length > rounds.length
    ? rounds.map((_, i) => dates[Math.floor((i * dates.length) / rounds.length)])
    : dates.slice(0, rounds.length);
  const games: GenGame[] = [];
  rounds.forEach((pairs, i) => {
    const date = chosen[i];
    if (!date) return;
    const time = o.times[dayOfWeek(date)] || '19:30';
    for (const p of pairs) games.push({ date, time, homeTeamId: p.home, awayTeamId: p.away });
  });
  const placedRounds = chosen.filter(Boolean).length;
  const unscheduled = rounds.slice(placedRounds).reduce((n, r) => n + r.length, 0);
  return { games, unscheduled, rounds: rounds.length, datesAvailable: dates.length };
}

// ------------------------------------------------------------------------------------------
// Teams' home dates
// ------------------------------------------------------------------------------------------
// A search: every free home date gets a visitor (or stays open). It changes a home date's
// visitor, swaps visitors between games on the same day, and keeps the change when the schedule
// gets better (simulated annealing). First it fits the matchups (no game missing, extra or on
// the wrong side of a home-and-away split), then it improves the soft rules below without
// breaking any matchup.
const W = { awayOnHomeDate: 12, threeInThree: 6, backToBack: 0.4, rematch: 0.25, balance: 3 };
const REMATCH_DAYS = 14;

export interface HomeSlot {
  id: number;
  teamId: number;
  date: string;
  time: string | null;
  venueName?: string | null;
  opponentId?: number | null;
}

export interface ExistingGame {
  homeTeamId: number;
  awayTeamId: number;
  date: string;
}

export interface HomeDatesInput {
  teams: GenTeam[];
  slots: HomeSlot[];
  /** games already on the schedule: they count toward the matchups */
  existing?: ExistingGame[];
  /** other games (another game type): the teams are busy that day, nothing counts */
  blocked?: ExistingGame[];
  matchups: Matchups;
  seed?: number;
  /** search length multiplier (default 1) */
  effort?: number;
}

export interface Unplaced {
  homeTeamId: number;
  awayTeamId: number;
  /** either team could host it */
  either: boolean;
  count: number;
  reason: string;
}

export interface PerTeam {
  teamId: number;
  homeDates: number;
  home: number;
  away: number;
  games: number;
  needed: number;
  neededHome: TeamNeed;
  unusedDates: number;
  backToBack: number;
  threeInThree: number;
  awayOnHomeDate: number;
}

export interface HomeDatesResult {
  games: GenGame[];
  unplaced: Unplaced[];
  unplacedCount: number;
  unused: { id: number; teamId: number; date: string; time: string | null }[];
  perTeam: PerTeam[];
  warnings: string[];
  existing: number;
  error?: string;
}

type Slot = HomeSlot & { ti: number; d: number; vis: number; locked: boolean };
type Cell = { opp: number; home: boolean; s: number };

export function fromHomeDates(o: HomeDatesInput, deadlineMs = Date.now() + 20_000): HomeDatesResult {
  const m = normalizeMatchups(o.matchups);
  const teams = o.teams || [];
  if (teams.length < 2) return { games: [], unplaced: [], unplacedCount: 0, unused: [], perTeam: [], warnings: [], existing: 0, error: 'Select at least two teams.' };
  const T = teams.length;
  const ids = teams.map(t => t.id);
  const idx = new Map(ids.map((id, i) => [id, i]));
  const rand = rng(o.seed || 7);
  const dayNum = (iso: string) => Math.round(parseDay(iso).getTime() / 86_400_000);
  const warnings: string[] = [];
  const name = (i: number) => teams[i].abbr || teams[i].name || `Team ${ids[i]}`;

  // games[t]: day -> { opp, home, s } (s: home date index, or -1 for a game the search can't change)
  const games: Map<number, Cell>[] = Array.from({ length: T }, () => new Map());
  const slotOn: Map<number, number>[] = Array.from({ length: T }, () => new Map());
  const slots: Slot[] = [];
  for (const sl of [...(o.slots || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const ti = idx.get(sl.teamId);
    if (ti == null || !/^\d{4}-\d{2}-\d{2}$/.test(sl.date || '')) continue;
    const d = dayNum(sl.date);
    if (slotOn[ti].has(d)) continue; // one home date a day
    slotOn[ti].set(d, slots.length);
    slots.push({ ...sl, ti, d, vis: -1, locked: false });
  }

  // need[a*T+b]: games a and b play; cnt[h*T+v]: games h hosts v
  const need = new Int16Array(T * T);
  const cnt = new Int16Array(T * T);
  for (let a = 0; a < T; a++) for (let b = 0; b < T; b++) if (a !== b) need[a * T + b] = gamesBetween(m, teams[a], teams[b]);
  const lockGame = (h: number, v: number, d: number) => {
    games[h].set(d, { opp: v, home: true, s: -1 });
    if (v >= 0) {
      games[v].set(d, { opp: h, home: false, s: -1 });
      cnt[h * T + v]++;
    }
  };
  const block = (g: ExistingGame) => {
    const d = dayNum(g.date);
    for (const id of [g.homeTeamId, g.awayTeamId]) {
      const t = idx.get(id);
      if (t != null && !games[t].has(d)) games[t].set(d, { opp: -1, home: id === g.homeTeamId, s: -1 });
    }
    const h = idx.get(g.homeTeamId);
    const si = h == null ? null : slotOn[h].get(d);
    if (si != null) slots[si].locked = true;
  };
  for (const g of o.blocked || []) block(g);
  let existing = 0;
  for (const g of o.existing || []) {
    const h = idx.get(g.homeTeamId);
    const v = idx.get(g.awayTeamId);
    if (h == null || v == null) {
      block(g);
      continue;
    }
    const d = dayNum(g.date);
    lockGame(h, v, d);
    const si = slotOn[h].get(d);
    if (si != null) slots[si].locked = true;
    existing++;
  }
  // home dates with an opponent already chosen
  const fixed: Slot[] = [];
  for (const sl of slots) {
    if (!sl.opponentId || sl.locked) continue;
    const v = idx.get(sl.opponentId);
    if (v == null || v === sl.ti) {
      warnings.push(`${sl.date}: ${name(sl.ti)}'s home date is set against a team that isn't in this schedule.`);
      continue;
    }
    if (games[sl.ti].has(sl.d) || games[v].has(sl.d)) {
      warnings.push(`${sl.date}: ${name(sl.ti)} vs ${name(v)} can't be played: one of them already has a game that day.`);
      continue;
    }
    lockGame(sl.ti, v, sl.d);
    sl.locked = true;
    sl.vis = v;
    fixed.push(sl);
  }
  for (let a = 0; a < T; a++) {
    for (let b = a + 1; b < T; b++) {
      const have = cnt[a * T + b] + cnt[b * T + a];
      const n = need[a * T + b];
      if (have > n) warnings.push(`${name(a)} and ${name(b)} already meet ${have} times, more than the ${n} the matchups call for.`);
    }
  }
  // days with more home dates than games that can be played
  const hostsOn = new Map<number, Slot[]>();
  for (const sl of slots) if (!sl.locked) hostsOn.set(sl.d, [...(hostsOn.get(sl.d) || []), sl]);
  let capacity = 0;
  for (const list of hostsOn.values()) {
    const d = list[0].d;
    const most = Math.floor(games.filter(g => !g.has(d)).length / 2);
    capacity += Math.min(list.length, most);
    if (list.length > most) {
      warnings.push(`${list[0].date}: ${list.length} teams have a home date, but only ${most} game${most === 1 ? '' : 's'} can be played that day, so at least ${list.length - most} of those home dates can't be used.`);
    }
  }
  // games that can't fit whatever the search does
  let stillNeeded = 0;
  let teamShort = 0;
  const homeLeft = new Array<number>(T).fill(0);
  for (let a = 0; a < T; a++) {
    for (let b = a + 1; b < T; b++) {
      const n = need[a * T + b];
      const ab = cnt[a * T + b];
      const ba = cnt[b * T + a];
      stillNeeded += Math.max(0, n - ab - ba);
      homeLeft[a] += Math.max(0, Math.floor(n / 2) - ab);
      homeLeft[b] += Math.max(0, Math.floor(n / 2) - ba);
    }
  }
  for (let t = 0; t < T; t++) teamShort += Math.max(0, homeLeft[t] - [...slotOn[t].values()].filter(si => !slots[si].locked).length);
  const cantFit = Math.max(0, stillNeeded - capacity, teamShort);

  const free = slots.map((_, i) => i).filter(i => !slots[i].locked && !games[slots[i].ti].has(slots[i].d));
  // how far a pair is from the matchups: missing or extra games, and games on the wrong side of the split
  const pairPen = (a: number, b: number) => {
    const ab = cnt[a * T + b];
    const ba = cnt[b * T + a];
    const n = need[a * T + b];
    const tot = ab + ba;
    return Math.abs(tot - n) + Math.max(0, Math.abs(ab - ba) - Math.max(n % 2, tot % 2)) / 2;
  };
  const teamCost = (t: number) => {
    const g = games[t];
    if (!g.size) return 0;
    const ds = [...g.keys()].sort((x, y) => x - y);
    let c = 0;
    let home = 0;
    const last = new Map<number, number>();
    for (let i = 0; i < ds.length; i++) {
      const d = ds[i];
      const e = g.get(d)!;
      if (e.home) home++;
      else if (slotOn[t].has(d)) c += W.awayOnHomeDate;
      if (i > 0 && d - ds[i - 1] === 1) c += W.backToBack;
      if (i > 1 && d - ds[i - 2] <= 2) c += W.threeInThree;
      if (e.opp > t) {
        const p = last.get(e.opp);
        if (p != null && d - p < REMATCH_DAYS) c += W.rematch * (REMATCH_DAYS - (d - p));
        last.set(e.opp, d);
      }
    }
    const diff = Math.abs(2 * home - ds.length);
    if (diff > 1) c += W.balance * (diff - 1);
    return c;
  };
  const setVis = (si: number, v: number) => {
    const sl = slots[si];
    if (games[sl.ti].has(sl.d) || games[v].has(sl.d)) return false;
    sl.vis = v;
    games[sl.ti].set(sl.d, { opp: v, home: true, s: si });
    games[v].set(sl.d, { opp: sl.ti, home: false, s: si });
    cnt[sl.ti * T + v]++;
    return true;
  };
  const clearVis = (si: number) => {
    const sl = slots[si];
    const v = sl.vis;
    if (v < 0) return;
    games[sl.ti].delete(sl.d);
    games[v].delete(sl.d);
    cnt[sl.ti * T + v]--;
    sl.vis = -1;
  };
  type Change = [number, number];
  const undo = (changes: Change[], old: number[]) => {
    for (const [si] of changes) clearVis(si);
    changes.forEach(([si], k) => {
      if (old[k] >= 0) setVis(si, old[k]);
    });
  };
  const apply = (changes: Change[]): number[] | null => {
    const old = changes.map(([si]) => slots[si].vis);
    for (const [si] of changes) clearVis(si);
    for (const [si, v] of changes) {
      if (v >= 0 && !setVis(si, v)) {
        undo(changes, old);
        return null;
      }
    }
    return old;
  };
  const pairsOf = (changes: Change[]) => {
    const ps = new Set<number>();
    for (const [si, v] of changes) {
      const sl = slots[si];
      for (const x of [sl.vis, v]) if (x >= 0) ps.add(sl.ti < x ? sl.ti * T + x : x * T + sl.ti);
    }
    return ps;
  };
  const hardOf = (ps: Set<number>) => {
    let h = 0;
    for (const k of ps) h += pairPen(Math.floor(k / T), k % T);
    return h;
  };
  const teamsOf = (changes: Change[]) => {
    const ts = new Set<number>();
    for (const [si, v] of changes) {
      const sl = slots[si];
      ts.add(sl.ti);
      if (sl.vis >= 0) ts.add(sl.vis);
      if (v >= 0) ts.add(v);
    }
    return ts;
  };
  // a visitor for home date si: the team the host still needs to play most, among those free that day
  const wanted = (si: number, onlyFree: boolean) => {
    const sl = slots[si];
    const h = sl.ti;
    let best: number[] = [];
    let bestGap = -Infinity;
    for (let v = 0; v < T; v++) {
      if (v === h || v === sl.vis) continue;
      const e = games[v].get(sl.d);
      if (onlyFree && e) continue;
      if (e && e.s < 0) continue;
      const gap = need[h * T + v] - cnt[h * T + v] - cnt[v * T + h];
      if (gap > bestGap) {
        bestGap = gap;
        best = [v];
      } else if (gap === bestGap) best.push(v);
    }
    return best.length ? best[Math.floor(rand() * best.length)] : -1;
  };

  // start: fill the home dates one by one with the team each host needs most
  for (const si of shuffle(free.slice(), rand)) {
    if (games[slots[si].ti].has(slots[si].d)) continue;
    const v = wanted(si, true);
    if (v >= 0 && need[slots[si].ti * T + v] - cnt[slots[si].ti * T + v] - cnt[v * T + slots[si].ti] > 0) setVis(si, v);
  }
  let hard = 0;
  for (let a = 0; a < T; a++) for (let b = a + 1; b < T; b++) hard += pairPen(a, b);

  if (free.length) {
    const effort = Math.max(0.1, Math.min(5, Number(o.effort) || 1));
    // the changes that give home date si the visitor v (-1: no game)
    const moveTo = (si: number, v: number): Change[] | null => {
      const sl = slots[si];
      const h = sl.ti;
      const u = sl.vis;
      if (v === h || v === u || (v < 0 && u < 0)) return null;
      let changes: Change[];
      if (v < 0) changes = [[si, -1]];
      else {
        const e = games[v].get(sl.d);
        if (!e) changes = [[si, v]];
        else if (e.s < 0) return null;
        else if (!e.home) changes = [[si, v], [e.s, u]]; // v visits elsewhere that day: swap visitors
        else changes = [[si, v], [e.s, u >= 0 && u !== slots[e.s].ti ? u : -1]]; // v is at home that day: our old visitor goes there
        // the host was visiting someone else that day: it stays home instead
        const eh = u < 0 ? games[h].get(sl.d) : null;
        if (eh) {
          if (eh.s < 0) return null;
          if (!changes.some(([s2]) => s2 === eh.s)) changes.push([eh.s, -1]);
        }
      }
      if (changes.some(([s2, x]) => x >= 0 && x === slots[s2].ti)) return null;
      return changes;
    };
    const propose = () => {
      const si = free[Math.floor(rand() * free.length)];
      const r = rand();
      return moveTo(si, r < 0.5 ? wanted(si, false) : r < 0.97 ? Math.floor(rand() * T) : -1);
    };
    const snapshot = () => slots.map(x => x.vis);
    const restore = (snap: number[]) => {
      for (const si of free) clearVis(si);
      for (const si of free) if (snap[si] >= 0) setVis(si, snap[si]);
    };
    const freeOf: number[][] = Array.from({ length: T }, () => []);
    for (const si of free) freeOf[slots[si].ti].push(si);
    // pairs still short of games (or on the wrong side of the split): [host who should get it, visitor]
    const short = () => {
      const out: [number, number][] = [];
      for (let a = 0; a < T; a++) {
        for (let b = a + 1; b < T; b++) {
          const ab = cnt[a * T + b];
          const ba = cnt[b * T + a];
          const n = need[a * T + b];
          const up = Math.ceil(n / 2);
          if (ab + ba < n) {
            if (ab < up) out.push([a, b]);
            if (ba < up) out.push([b, a]);
          } else if (Math.abs(ab - ba) > n % 2) out.push(ab < ba ? [a, b] : [b, a]);
        }
      }
      return out;
    };
    // try that game on every home date of the host and keep the best way
    const targeted = () => {
      const list = short();
      if (!list.length) return null;
      const [a, b] = list[Math.floor(rand() * list.length)];
      let best: Change[] | null = null;
      let bestDh = Infinity;
      for (const si of freeOf[a]) {
        const changes = moveTo(si, b);
        if (!changes) continue;
        const ps = pairsOf(changes);
        const hb = hardOf(ps);
        const old = apply(changes);
        if (!old) continue;
        const dh = hardOf(ps) - hb;
        undo(changes, old);
        if (dh < bestDh || (dh === bestDh && rand() < 0.5)) {
          bestDh = dh;
          best = changes;
        }
      }
      return best;
    };

    // 1. fit the matchups: only missing, extra and wrong-side games count; restart when stuck
    let best = snapshot();
    let bestHard = hard;
    const deadline = Math.min(deadlineMs, Date.now() + Math.max(2500, 160 * T) * effort);
    const stepsA = Math.round(Math.max(150_000, free.length * 3000) * effort);
    for (let run = 0; bestHard > cantFit && run < 6 && Date.now() < deadline; run++) {
      if (run) {
        restore(best);
        hard = bestHard;
      }
      for (let step = 0; step < stepsA && hard > cantFit; step++) {
        const temp = 1.2 * Math.pow(0.04 / 1.2, step / stepsA);
        const changes = rand() < 0.2 ? targeted() : propose();
        if (!changes) continue;
        const ps = pairsOf(changes);
        const hb = hardOf(ps);
        const old = apply(changes);
        if (!old) continue;
        const dh = hardOf(ps) - hb;
        if (dh <= 0 || rand() < Math.exp(-dh / temp)) {
          hard += dh;
          if (hard < bestHard) {
            bestHard = hard;
            best = snapshot();
          }
        } else undo(changes, old);
        if ((step & 4095) === 0 && Date.now() > deadline) break;
      }
    }
    restore(best);
    hard = bestHard;

    // 2. better rest days, spacing and home dates, without giving up any of that
    let soft = 0;
    for (let t = 0; t < T; t++) soft += teamCost(t);
    let bestSoft = soft;
    best = snapshot();
    const stepsB = Math.round(Math.min(400_000, Math.max(60_000, free.length * 800)) * effort);
    for (let step = 0; step < stepsB; step++) {
      if ((step & 4095) === 0 && Date.now() > deadlineMs) break;
      const temp = 6 * Math.pow(0.1 / 6, step / stepsB);
      const changes = propose();
      if (!changes) continue;
      const ps = pairsOf(changes);
      const hb = hardOf(ps);
      const ts = teamsOf(changes);
      let old = apply(changes);
      if (!old) continue;
      const dh = hardOf(ps) - hb;
      if (dh > 0) {
        undo(changes, old);
        continue;
      }
      let sa = 0;
      for (const t of ts) sa += teamCost(t);
      undo(changes, old);
      let sb = 0;
      for (const t of ts) sb += teamCost(t);
      old = apply(changes);
      if (!old) continue;
      const delta = sa - sb;
      if (dh < 0 || delta <= 0 || rand() < Math.exp(-delta / temp)) {
        soft += delta;
        hard += dh;
        if (dh < 0 || soft < bestSoft - 1e-9) {
          bestSoft = soft;
          best = snapshot();
        }
      } else undo(changes, old);
    }
    restore(best);
  }

  // results
  const out: GenGame[] = [];
  for (const sl of slots) {
    if (sl.vis < 0 || (sl.locked && !fixed.includes(sl))) continue;
    out.push({
      date: sl.date, time: sl.time || null, venueName: sl.venueName || null, homeTeamId: ids[sl.ti], awayTeamId: ids[sl.vis], homeDateId: sl.id,
      ...(fixed.includes(sl) ? { fixed: true } : {}),
    });
  }
  out.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')) || a.homeTeamId - b.homeTeamId);

  // what's missing: per pair, the games still to play and who should host them
  const freeLeft = (t: number) => [...slotOn[t].values()].filter(si => !slots[si].locked && slots[si].vis < 0 && !games[t].has(slots[si].d)).length;
  const unplaced: Unplaced[] = [];
  let unplacedCount = 0;
  for (let a = 0; a < T; a++) {
    for (let b = a + 1; b < T; b++) {
      const ab = cnt[a * T + b];
      const ba = cnt[b * T + a];
      const n = need[a * T + b];
      const missing = n - ab - ba;
      if (missing <= 0) {
        if (Math.abs(ab - ba) > Math.max(n % 2, (ab + ba) % 2)) {
          warnings.push(`${name(ab > ba ? a : b)} hosts ${name(ab > ba ? b : a)} ${Math.max(ab, ba)} times and visits ${Math.min(ab, ba)} times.`);
        }
        continue;
      }
      unplacedCount += missing;
      const half = Math.floor(n / 2);
      let ha = Math.max(0, half - ab);
      let hb = Math.max(0, half - ba);
      let either = missing - ha - hb;
      if (either < 0) {
        ha = Math.min(ha, missing);
        hb = missing - ha;
        either = 0;
      }
      const reasonFor = (h: number) => (!slotOn[h].size ? `${name(h)} has no home dates`
        : !freeLeft(h) ? `${name(h)} needs more home dates` : `no ${name(h)} home date left on a day when both teams are free`);
      if (ha) unplaced.push({ homeTeamId: ids[a], awayTeamId: ids[b], either: false, count: ha, reason: reasonFor(a) });
      if (hb) unplaced.push({ homeTeamId: ids[b], awayTeamId: ids[a], either: false, count: hb, reason: reasonFor(b) });
      if (either) {
        unplaced.push({
          homeTeamId: ids[a], awayTeamId: ids[b], either: true, count: either,
          reason: !slotOn[a].size && !slotOn[b].size ? 'neither team has home dates'
            : !freeLeft(a) && !freeLeft(b) ? 'both teams need more home dates' : 'no home date left on a day when both teams are free',
        });
      }
    }
  }
  const unused = slots.filter(sl => !sl.locked && sl.vis < 0).map(sl => ({ id: sl.id, teamId: ids[sl.ti], date: sl.date, time: sl.time || null }));
  const needs = teamNeeds(teams, m);
  const perTeam: PerTeam[] = teams.map((t, i) => {
    const ds = [...games[i].keys()].sort((x, y) => x - y);
    let home = 0;
    let b2b = 0;
    let three = 0;
    let awayOnHome = 0;
    ds.forEach((d, j) => {
      const e = games[i].get(d)!;
      if (e.home) home++;
      else if (slotOn[i].has(d)) awayOnHome++;
      if (j > 0 && d - ds[j - 1] === 1) b2b++;
      if (j > 1 && d - ds[j - 2] <= 2) three++;
    });
    return {
      teamId: t.id, homeDates: slotOn[i].size, home, away: ds.length - home, games: ds.length, needed: needs.get(t.id)!.games,
      neededHome: needs.get(t.id)!, unusedDates: unused.filter(x => x.teamId === t.id).length, backToBack: b2b, threeInThree: three, awayOnHomeDate: awayOnHome,
    };
  });
  return { games: out, unplaced, unplacedCount, unused, perTeam, warnings, existing };
}
