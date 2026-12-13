// Milestones: a player's first goal, 50th point or 25th win, and the big nights (a hat trick, a
// five-point game), found game by game in the order the games were played. Pure: the loader
// (site/milestones.ts) feeds it every final game of a league and keeps the running career totals.
//
// Career totals count the games on the site, the regular season and the playoffs apart (exhibition
// games have none), so the site only tells career milestones when the league says it has every game
// (settings.historyComplete). A big night is a big night for anyone.
import { ordinal } from '@/lib/text';

export type MilestoneType = 'regular' | 'playoff';
export type CareerStat = 'goals' | 'assists' | 'points' | 'gp' | 'wins' | 'shutouts';
export type NightStat = 'goals' | 'points';

/** The career totals that are milestones: the first one (when `first`), then every `every`. */
export const STEPS: Record<MilestoneType, Record<CareerStat, { first?: boolean; every: number }>> = {
  regular: { goals: { first: true, every: 25 }, assists: { every: 50 }, points: { first: true, every: 50 }, gp: { every: 100 }, wins: { first: true, every: 25 }, shutouts: { first: true, every: 5 } },
  playoff: { goals: { first: true, every: 10 }, assists: { every: 25 }, points: { first: true, every: 25 }, gp: { every: 50 }, wins: { first: true, every: 10 }, shutouts: { first: true, every: 5 } },
};
/** The big nights: this many goals (a hat trick and up), or this many points. */
export const NIGHT: Record<NightStat, number> = { goals: 3, points: 5 };

const isStep = (n: number, s: { first?: boolean; every: number }) => (n === 1 ? !!s.first : n > 0 && n % s.every === 0);

export interface Milestone {
  kind: 'career' | 'night';
  stat: CareerStat;
  n: number;
  playerId: number;
  teamId: number;
  /** 0: the game itself (a 100th game, a win) */
  period: number;
  elapsed: number;
  goalId: number | null;
}

/** What the detector needs of a game. */
export interface MilestoneGame {
  status: string;
  goals: Array<{ id: number; teamId: number; period: number; elapsed: number; playerId: number | null; assist1Id: number | null; assist2Id: number | null }>;
  goalies: Array<{ playerId: number; teamId: number; toi: number; decision: string | null; so: number }>;
  /** players dressed (the lineup) */
  lineup: Array<{ playerId: number; teamId: number }>;
  /** players who took a penalty (they played, lineup or not) */
  penalties: Array<{ playerId: number | null; teamId: number }>;
}

export interface Totals { gp: number; g: number; a: number; pts: number; w: number; so: number }
export type TotalsMap = Map<number, Totals>;

/**
 * What a game's players reached in it, in the order it happened. `tot` holds everyone's career
 * totals before the game and is brought up to date. A big night is listed at each step (the hat
 * trick at the third goal, then the four-goal game at the fourth): collapse() keeps the biggest.
 */
export function detect(g: MilestoneGame, tot: TotalsMap, type: MilestoneType, eligible: (playerId: number) => boolean, isGoalie: (playerId: number) => boolean): Milestone[] {
  const S = STEPS[type];
  const out: Milestone[] = [];
  const T = (pid: number) => {
    let t = tot.get(pid);
    if (!t) tot.set(pid, (t = { gp: 0, g: 0, a: 0, pts: 0, w: 0, so: 0 }));
    return t;
  };
  type At = { period: number; elapsed: number; goalId: number | null };
  const career = (pid: number, tid: number, stat: CareerStat, n: number, at: At) => {
    if (isStep(n, S[stat]) && eligible(pid)) out.push({ kind: 'career', stat, n, playerId: pid, teamId: tid, ...at });
  };
  const night = (pid: number, tid: number, stat: NightStat, n: number, at: At) => {
    if (n >= NIGHT[stat]) out.push({ kind: 'night', stat, n, playerId: pid, teamId: tid, ...at });
  };
  const start: At = { period: 0, elapsed: 0, goalId: null };

  // who played: skaters in the lineup or on the score sheet; goalies who were in net
  const played = new Map<number, number>();
  for (const l of g.lineup) played.set(l.playerId, l.teamId);
  for (const gl of g.goals) for (const pid of [gl.playerId, gl.assist1Id, gl.assist2Id]) if (pid) played.set(pid, gl.teamId);
  for (const p of g.penalties) if (p.playerId) played.set(p.playerId, p.teamId);
  const inNet = new Map(g.goalies.filter(r => r.toi > 0).map(r => [r.playerId, r.teamId]));
  for (const pid of [...played.keys()]) if (isGoalie(pid) && !inNet.has(pid)) played.delete(pid);
  for (const [pid, tid] of inNet) played.set(pid, tid);
  for (const [pid, tid] of played) career(pid, tid, 'gp', ++T(pid).gp, start);

  const tonight = new Map<number, { g: number; pts: number }>();
  const N = (pid: number) => {
    let t = tonight.get(pid);
    if (!t) tonight.set(pid, (t = { g: 0, pts: 0 }));
    return t;
  };
  for (const gl of g.goals) {
    const at: At = { period: gl.period, elapsed: gl.elapsed, goalId: gl.id };
    if (gl.playerId) {
      const t = T(gl.playerId), nt = N(gl.playerId);
      t.g++; t.pts++; nt.g++; nt.pts++;
      career(gl.playerId, gl.teamId, 'goals', t.g, at);
      // a first goal is the first point too: told once
      if (t.pts > 1 || t.g !== 1) career(gl.playerId, gl.teamId, 'points', t.pts, at);
      night(gl.playerId, gl.teamId, 'goals', nt.g, at);
      night(gl.playerId, gl.teamId, 'points', nt.pts, at);
    }
    for (const aid of [gl.assist1Id, gl.assist2Id]) {
      if (!aid) continue;
      const t = T(aid), nt = N(aid);
      t.a++; t.pts++; nt.pts++;
      career(aid, gl.teamId, 'assists', t.a, at);
      career(aid, gl.teamId, 'points', t.pts, at);
      night(aid, gl.teamId, 'points', nt.pts, at);
    }
  }

  // the goalies, once the game is over
  if (g.status === 'final') {
    for (const r of g.goalies) {
      if (r.decision === 'W') career(r.playerId, r.teamId, 'wins', ++T(r.playerId).w, start);
      if (r.so) career(r.playerId, r.teamId, 'shutouts', ++T(r.playerId).so, start);
    }
  }
  return out;
}

/** A big night told once, at its biggest: a fourth goal makes the hat trick a four-goal game. */
export function collapse<M extends Pick<Milestone, 'kind' | 'playerId' | 'stat'>>(list: M[]): M[] {
  const last = new Map<string, number>();
  list.forEach((m, i) => { if (m.kind === 'night') last.set(`${m.playerId}:${m.stat}`, i); });
  return list.filter((m, i) => m.kind !== 'night' || last.get(`${m.playerId}:${m.stat}`) === i);
}

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const NOUN: Record<CareerStat, string> = { goals: 'goal', assists: 'assist', points: 'point', gp: 'game', wins: 'win', shutouts: 'shutout' };

/** "Hat trick", "Five-point game", "First career goal", "50th career point", "10th career playoff goal" */
export function milestoneLabel(m: Pick<Milestone, 'kind' | 'stat' | 'n'>, type: MilestoneType): string {
  if (m.kind === 'night') {
    if (m.stat === 'goals' && m.n === 3) return 'Hat trick';
    return `${WORDS[m.n] || m.n}-${m.stat === 'goals' ? 'goal' : 'point'} game`;
  }
  if (m.n === 1) return `First ${type === 'playoff' ? 'playoff' : 'career'} ${NOUN[m.stat]}`;
  return `${ordinal(m.n)} career ${type === 'playoff' ? 'playoff ' : ''}${NOUN[m.stat]}`;
}

/** For a recap: "scored a first career goal", "reached 50 career points", "had a hat trick". */
export function milestonePhrase(m: Pick<Milestone, 'kind' | 'stat' | 'n'>, type: MilestoneType): string {
  const po = type === 'playoff' ? 'playoff ' : '';
  if (m.kind === 'night') return m.stat === 'goals' && m.n === 3 ? 'had a hat trick' : `had a ${milestoneLabel(m, type).toLowerCase()}`;
  if (m.n === 1) {
    if (m.stat === 'goals') return `scored a first career ${po}goal`;
    if (m.stat === 'shutouts') return `posted a first career ${po}shutout`;
    return `earned a first career ${po}${NOUN[m.stat]}`;
  }
  if (m.stat === 'gp') return `played a ${ordinal(m.n)} career ${po}game`;
  return `reached ${m.n} career ${po}${NOUN[m.stat]}s`;
}
