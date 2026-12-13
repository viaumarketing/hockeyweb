// One game, worked out from its events: goals with the running score and the game-winner, each
// goalie's time, shots against, goals against and decision, shots by period, and power-play
// chances. Pure: the same events always give the same result, so it's cached and tested freely.
import type { gameEvents, games } from '@/db/schema';
import { clockRemainingMs } from './format';
import { givesPowerPlay, type PenaltyRules } from './penalties';
import { periodLengthSec, type ResolvedSettings } from './settings';

export type GameLike = Pick<typeof games.$inferSelect,
  'id' | 'gameType' | 'status' | 'period' | 'intermission' | 'clockMode' | 'clockRemainingMs' | 'clockRunning' | 'clockStartedAt'
  | 'homeTeamId' | 'awayTeamId' | 'homeScore' | 'awayScore' | 'finalType'>;

export type EventLike = Pick<typeof gameEvents.$inferSelect,
  'id' | 'type' | 'teamId' | 'period' | 'elapsed' | 'playerId' | 'assist1Id' | 'assist2Id' | 'strength'
  | 'penaltyClassId' | 'infraction' | 'pim' | 'servedById'>;

export interface ShotLike {
  teamId: number;
  period: number;
  shots: number;
}

export type AnalyzedGoal = EventLike & {
  /** seconds from the start of the game */
  abs: number;
  homeScore: number;
  awayScore: number;
  gwg: boolean;
  emptyNet: boolean;
};

export type Decision = 'W' | 'L' | 'OTL' | 'SOL';

export interface GoalieLine {
  playerId: number;
  teamId: number;
  /** seconds in net */
  toi: number;
  sa: number;
  ga: number;
  decision: Decision | null;
  so: 0 | 1;
}

export interface Tenure {
  playerId: number | null;
  st: number;
  en: number;
}

export interface GameAnalysis {
  goals: AnalyzedGoal[];
  goalies: GoalieLine[];
  /** shots[team][period] */
  shots: Record<number, Record<number, number>>;
  shotTotals: Record<number, number>;
  /** goals[team][period] */
  scoreByPeriod: Record<number, Record<number, number>>;
  lastPeriod: number;
  /** power-play chances each team had */
  ppOpp: Record<number, number>;
  winner: number | null;
  loser: number | null;
  gwgId: number | null;
  /** seconds of the game played so far (or in all) */
  end: number;
  tenures: Record<number, Tenure[]>;
}

function tenureAt(ten: Tenure[], t: number): Tenure | null {
  let found: Tenure | null = null;
  for (let i = 0; i < ten.length; i++) {
    const tn = ten[i];
    if (tn.st < t || (i === 0 && tn.st <= t)) found = tn;
    else break;
  }
  return found;
}

/** The goalie in net at time t, or the one who was in last (an empty net counts for nobody). */
function goalieAtNonNull(ten: Tenure[], t: number): Tenure | null {
  const tn = tenureAt(ten, t);
  if (tn && tn.playerId != null) return tn;
  const idx = tn ? ten.indexOf(tn) : ten.length;
  for (let i = idx - 1; i >= 0; i--) if (ten[i].playerId != null) return ten[i];
  return ten.find(x => x.playerId != null) || null;
}

export function analyzeGame(
  g: GameLike,
  events: EventLike[],
  shotRows: ShotLike[],
  s: ResolvedSettings,
  rules: PenaltyRules,
  nowMs = Date.now(),
): GameAnalysis {
  const H = g.homeTeamId;
  const A = g.awayTeamId;
  const N = s.periods.count;
  const plen = (p: number) => periodLengthSec(p, g.gameType, s);
  const offset = (p: number) => {
    let t = 0;
    for (let i = 1; i < p; i++) t += plen(i);
    return t;
  };
  const absT = (e: { period: number; elapsed: number | null }) => offset(e.period) + (e.elapsed || 0);
  const live = g.status === 'live';
  const final = g.status === 'final';
  const extra = g.finalType === 'OT' || g.finalType === 'SO';

  let lastPeriod = 0;
  for (const e of events) lastPeriod = Math.max(lastPeriod, e.period);
  for (const r of shotRows) if (r.shots > 0) lastPeriod = Math.max(lastPeriod, r.period);
  if (live) lastPeriod = Math.max(lastPeriod, g.period ?? 0);
  if (final) lastPeriod = Math.max(lastPeriod, extra ? N + 1 : N);

  const goals: AnalyzedGoal[] = events
    .filter(e => e.type === 'goal')
    .map(e => ({ ...e, abs: absT(e), homeScore: 0, awayScore: 0, gwg: false, emptyNet: false }))
    .sort((a, b) => a.abs - b.abs || a.id - b.id);

  // how much of the game has been played
  let end = 0;
  if (final) {
    if (g.finalType === 'OT') {
      const lastG = goals[goals.length - 1];
      end = lastG && lastG.period > N ? lastG.abs : offset(lastPeriod) + plen(lastPeriod);
    } else if (g.finalType === 'SO') {
      const p = Math.max(lastPeriod, N + 1);
      end = offset(p) + plen(p);
    } else {
      end = offset(N) + plen(N);
    }
  } else if (live && (g.period ?? 0) > 0) {
    const p = g.period!;
    const len = plen(p);
    if (g.intermission) end = offset(p) + len;
    else if (g.clockMode === 'arena') {
      // timed on the arena clock: the game has at least reached its latest event
      let last = 0;
      for (const e of events) if (e.period === p) last = Math.max(last, e.elapsed || 0);
      end = offset(p) + Math.min(len, last);
    } else {
      const rem = clockRemainingMs(g, nowMs);
      const remSec = rem == null ? len : Math.min(rem / 1000, len);
      end = offset(p) + len - remSec;
    }
  }

  // running score and goals by period
  const scoreByPeriod: Record<number, Record<number, number>> = { [H]: {}, [A]: {} };
  let hs = 0;
  let as = 0;
  for (const gl of goals) {
    if (gl.teamId === H) hs++;
    else as++;
    gl.homeScore = hs;
    gl.awayScore = as;
    const sp = scoreByPeriod[gl.teamId];
    if (sp) sp[gl.period] = (sp[gl.period] || 0) + 1;
  }

  // winner and game-winning goal: the winner's goal that put it one ahead of the loser's final total
  let winner: number | null = null;
  let loser: number | null = null;
  let decisionTime: number | null = null;
  let gwgId: number | null = null;
  if (final && g.homeScore !== g.awayScore) {
    winner = (g.homeScore ?? 0) > (g.awayScore ?? 0) ? H : A;
    loser = winner === H ? A : H;
    if (g.finalType === 'SO') {
      decisionTime = end;
    } else {
      const loserGoals = goals.filter(x => x.teamId === loser).length;
      const gw = goals.filter(x => x.teamId === winner)[loserGoals];
      if (gw) {
        gw.gwg = true;
        gwgId = gw.id;
        decisionTime = gw.abs;
      } else decisionTime = end;
    }
  }

  // shots
  const shots: Record<number, Record<number, number>> = { [H]: {}, [A]: {} };
  for (const r of shotRows) if (shots[r.teamId]) shots[r.teamId][r.period] = (shots[r.teamId][r.period] || 0) + r.shots;
  const sum = (o: Record<number, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const shotTotals: Record<number, number> = { [H]: sum(shots[H]), [A]: sum(shots[A]) };

  // goalies: who was in net when, and what happened while they were
  const goalies: GoalieLine[] = [];
  const tenures: Record<number, Tenure[]> = {};
  for (const tid of [H, A]) {
    const opp = tid === H ? A : H;
    const changes = events
      .filter(e => e.type === 'goalie' && e.teamId === tid)
      .map(e => ({ playerId: e.playerId, t: absT(e), id: e.id }))
      .sort((a, b) => a.t - b.t || a.id - b.id);
    const ten: Tenure[] = changes.map((c, i) => {
      const next = changes[i + 1];
      const en = Math.max(c.t, next ? Math.min(next.t, Math.max(end, c.t)) : end);
      return { playerId: c.playerId, st: c.t, en };
    });
    tenures[tid] = ten;
    const oppGoals = goals.filter(x => x.teamId === opp);
    for (const gl of oppGoals) {
      const tn = tenureAt(ten, gl.abs);
      if ((tn && tn.playerId == null) || gl.strength === 'EN') gl.emptyNet = true;
    }
    const real = ten.filter(x => x.playerId != null);
    const distinct = new Set(real.map(x => x.playerId));
    const per = new Map<number, GoalieLine & { saFrac: number }>();
    for (const tn of real) {
      const pid = tn.playerId!;
      let rec = per.get(pid);
      if (!rec) {
        rec = { playerId: pid, teamId: tid, toi: 0, sa: 0, ga: 0, saFrac: 0, decision: null, so: 0 };
        per.set(pid, rec);
      }
      rec.toi += Math.max(0, tn.en - tn.st);
      rec.ga += oppGoals.filter(x => !x.emptyNet && tenureAt(ten, x.abs) === tn).length;
      // shots against: each period's shots shared by the time each goalie was in net
      for (const [pStr, n] of Object.entries(shots[opp])) {
        const p = Number(pStr);
        const ps = offset(p);
        const pe = Math.min(ps + plen(p), Math.max(end, ps));
        if (pe <= ps) {
          if (tenureAt(ten, ps) === tn) rec.saFrac += n;
          continue;
        }
        const ov = Math.max(0, Math.min(tn.en, pe) - Math.max(tn.st, ps));
        rec.saFrac += (n * ov) / (pe - ps);
      }
    }
    const enGoals = oppGoals.filter(x => x.emptyNet).length;
    for (const rec of per.values()) {
      const { saFrac, ...line } = rec;
      line.sa = distinct.size === 1 ? Math.max(0, shotTotals[opp] - enGoals) : Math.round(saFrac);
      line.sa = Math.max(line.sa, line.ga);
      if (final && distinct.size === 1 && oppGoals.length === 0) line.so = 1;
      goalies.push(line);
    }
  }
  if (decisionTime != null && winner != null && loser != null) {
    const w = goalieAtNonNull(tenures[winner] || [], decisionTime);
    const l = goalieAtNonNull(tenures[loser] || [], decisionTime);
    const wr = w && goalies.find(x => x.teamId === winner && x.playerId === w.playerId);
    const lr = l && goalies.find(x => x.teamId === loser && x.playerId === l.playerId);
    if (wr) wr.decision = 'W';
    if (lr) lr.decision = g.finalType === 'OT' ? 'OTL' : g.finalType === 'SO' ? 'SOL' : 'L';
  }

  // power-play chances: penalties at the same moment cancel each other out
  const ppOpp: Record<number, number> = { [H]: 0, [A]: 0 };
  const buckets = new Map<string, Record<number, number>>();
  for (const e of events) {
    if (e.type !== 'penalty' || !givesPowerPlay(rules, e)) continue;
    const k = `${e.period}:${e.elapsed}`;
    const b = buckets.get(k) || { [H]: 0, [A]: 0 };
    b[e.teamId] = (b[e.teamId] || 0) + 1;
    buckets.set(k, b);
  }
  for (const b of buckets.values()) {
    const d = (b[H] || 0) - (b[A] || 0);
    if (d > 0) ppOpp[A] += d;
    else if (d < 0) ppOpp[H] += -d;
  }

  return { goals, goalies, shots, shotTotals, scoreByPeriod, lastPeriod, ppOpp, winner, loser, gwgId, end, tenures };
}

/** Plus/minus counts even-strength, shorthanded and empty-net goals, never power-play goals or penalty shots. */
export function countsForPlusMinus(goal: { strength: string | null }): boolean {
  return goal.strength !== 'PP' && goal.strength !== 'PS';
}

/** A team's result in a final game: W, L, OTL, SOL or T. */
export function resultFor(g: { homeTeamId: number; homeScore: number | null; awayScore: number | null; finalType: string | null }, teamId: number): string {
  const home = teamId === g.homeTeamId;
  const gf = (home ? g.homeScore : g.awayScore) ?? 0;
  const ga = (home ? g.awayScore : g.homeScore) ?? 0;
  if (gf > ga) return 'W';
  if (gf === ga) return 'T';
  return g.finalType === 'OT' ? 'OTL' : g.finalType === 'SO' ? 'SOL' : 'L';
}
