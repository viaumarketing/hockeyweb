// The draft's rules, without the database: the order of picks (the same each round, or snake), the
// order from the standings or a lottery, rebuilding the picks when the order changes (a traded pick
// keeps its new owner), the pick clock, and who is on the clock. Pure: for the office, the league
// site, the API and the tests.
import type { Tone } from '@/components/ui/Badge';
import { words } from '@/lib/text';

export type OrderType = 'straight' | 'snake';
export type DraftStatus = 'setup' | 'live' | 'paused' | 'complete';

export const DRAFT_STATUS: Record<string, string> = { setup: 'Not started', live: 'Live', paused: 'Paused', complete: 'Complete' };
export const DRAFT_TONE: Record<string, Tone> = { setup: 'neutral', live: 'red', paused: 'amber', complete: 'green' };
export const ORDER_TEXT: Record<string, string> = { straight: 'Same order every round', snake: 'Snake (reverses every round)' };

export const MAX_ROUNDS = 30;
export const MIN_PICK_SECONDS = 10;
export const MAX_PICK_SECONDS = 3600;

// ---------------------------------------------------------------------------------------------
// The order
// ---------------------------------------------------------------------------------------------

export interface PlannedPick {
  round: number;
  /** the pick within its round */
  pick: number;
  overall: number;
  teamId: number;
}

/** Every pick of a draft from its order: the same order each round, or reversed every second round (snake). */
export function pickSequence(order: number[], rounds: number, type: OrderType | string): PlannedPick[] {
  const out: PlannedPick[] = [];
  let overall = 0;
  for (let r = 1; r <= rounds; r++) {
    const seq = type === 'snake' && r % 2 === 0 ? [...order].reverse() : order;
    seq.forEach((teamId, i) => out.push({ round: r, pick: i + 1, overall: ++overall, teamId }));
  }
  return out;
}

/**
 * The order from a season's standings: the last-place team picks first. `standings` is the table
 * from first place down; teams without a standing (new teams) follow, in the order given.
 */
export function reverseStandings(standings: number[], teams: number[]): number[] {
  const inDraft = new Set(teams);
  const ranked = [...new Set(standings)].filter(id => inDraft.has(id)).reverse();
  return [...ranked, ...teams.filter(id => !ranked.includes(id))];
}

/** A random number generator from a seed (mulberry32): the same seed always gives the same draw. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The teams in a random order (a lottery), the same again for the same seed. */
export function lotteryOrder<T>(items: T[], seed: number): T[] {
  const rnd = seededRandom(seed);
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** The order a form sends ("12,7,9"): teams of the league only, each once, in the order given. */
export function readOrder(raw: string, teamIds: Set<number>): number[] {
  const out: number[] = [];
  for (const part of String(raw ?? '').split(',')) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && teamIds.has(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

export interface ExistingPick {
  id: number;
  round: number;
  /** the team the pick first belonged to (it may have been traded since) */
  originalTeamId: number;
}

export interface PickPlan {
  /** picks that stay, at their new place; their owner doesn't change (a traded pick stays traded) */
  keep: Array<{ id: number; round: number; pick: number; overall: number }>;
  /** picks to create, owned by the team they belong to */
  add: PlannedPick[];
  /** picks that are no longer in the draft: a team taken out of the order, fewer rounds */
  drop: ExistingPick[];
}

/**
 * The picks for an order, from the picks there are now. A pick is the same pick when it is the same
 * team's pick in the same round, so it keeps its id (trades point at it) and its owner.
 */
export function planPicks(existing: ExistingPick[], order: number[], rounds: number, type: OrderType | string): PickPlan {
  const old = new Map<string, ExistingPick>();
  for (const k of existing) if (!old.has(`${k.round}:${k.originalTeamId}`)) old.set(`${k.round}:${k.originalTeamId}`, k);
  const keep: PickPlan['keep'] = [];
  const add: PlannedPick[] = [];
  const kept = new Set<number>();
  for (const p of pickSequence(order, rounds, type)) {
    const prev = old.get(`${p.round}:${p.teamId}`);
    if (prev && !kept.has(prev.id)) {
      keep.push({ id: prev.id, round: p.round, pick: p.pick, overall: p.overall });
      kept.add(prev.id);
    } else add.push(p);
  }
  return { keep, add, drop: existing.filter(k => !kept.has(k.id)) };
}

// ---------------------------------------------------------------------------------------------
// The pick clock
// ---------------------------------------------------------------------------------------------

export interface ClockFields {
  status: string;
  /** seconds per pick; null: picks are not timed */
  pickSeconds: number | null;
  /** when the pick on the clock started (live) */
  clockStartedAt: Date | number | null;
  /** seconds left when the draft was paused */
  pausedRemaining: number | null;
}

const ms = (t: Date | number) => (typeof t === 'number' ? t : t.getTime());

/** Seconds left for the pick on the clock, never below zero; null when picks are not timed. */
export function secondsLeft(d: ClockFields, now = Date.now()): number | null {
  if (!d.pickSeconds) return null;
  if (d.status === 'paused') return Math.min(d.pickSeconds, Math.max(0, d.pausedRemaining ?? d.pickSeconds));
  if (d.status !== 'live' || d.clockStartedAt == null) return d.pickSeconds;
  return Math.max(0, d.pickSeconds - (now - ms(d.clockStartedAt)) / 1000);
}

/** The clock as the draft starts or resumes: after a pause it carries on from where it stopped. */
export function clockOnStart(d: ClockFields, now = Date.now()): { clockStartedAt: Date; pausedRemaining: null } {
  const left = d.status === 'paused' ? secondsLeft(d, now) : d.pickSeconds;
  const used = d.pickSeconds && left != null ? (d.pickSeconds - left) * 1000 : 0;
  return { clockStartedAt: new Date(now - used), pausedRemaining: null };
}

/** The clock as the draft pauses: the seconds left are kept. */
export function clockOnPause(d: ClockFields, now = Date.now()): { pausedRemaining: number | null } {
  const left = secondsLeft(d, now);
  return { pausedRemaining: left == null ? null : Math.round(left) };
}

/** A fresh clock for the next pick (after a pick, a skip or an undo, or when the league restarts it). */
export function clockForNextPick(status: string, now = Date.now()): { clockStartedAt: Date | null; pausedRemaining: null } {
  return { clockStartedAt: status === 'live' ? new Date(now) : null, pausedRemaining: null };
}

/** Seconds as the clock shows them, rounded up: 90 → '1:30', 0.2 → '0:01'. */
export function countdownText(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** "2 minutes a pick", "90 seconds a pick" */
export function pickTimeText(sec: number | null): string {
  if (!sec) return 'No pick clock';
  if (sec % 60 === 0) return `${sec / 60} minute${sec === 60 ? '' : 's'} a pick`;
  return sec > 60 ? `${countdownText(sec)} a pick` : `${sec} seconds a pick`;
}

// ---------------------------------------------------------------------------------------------
// The board: who is on the clock
// ---------------------------------------------------------------------------------------------

export interface PickLike {
  id: number;
  overall: number;
  teamId: number;
  playerName: string | null;
  playerId: number | null;
  skipped: boolean;
}

/** A pick that has been made or passed. */
export const pickUsed = (k: Pick<PickLike, 'playerName' | 'playerId' | 'skipped'>): boolean => k.playerName != null || k.playerId != null || k.skipped;

const byOverall = <T extends PickLike>(picks: T[]) => [...picks].sort((a, b) => a.overall - b.overall);

/** The next pick to make (the first one not made or passed), or null when every pick is used. */
export function nextPick<T extends PickLike>(picks: T[]): T | null {
  return byOverall(picks).find(k => !pickUsed(k)) ?? null;
}

/** The last pick made or passed (what an undo takes back), or null. */
export function lastUsedPick<T extends PickLike>(picks: T[]): T | null {
  return byOverall(picks).filter(pickUsed).at(-1) ?? null;
}

/** The picks after the one on the clock, in order. */
export function picksAfter<T extends PickLike>(picks: T[], current: T | null, n = 6): T[] {
  if (!current) return [];
  return byOverall(picks).filter(k => !pickUsed(k) && k.overall > current.overall).slice(0, n);
}

/**
 * Who may make the pick on the clock: the league office while the draft is live or paused, and the
 * managers of the team on the clock while it is live.
 */
export function mayPick(status: string, isAdmin: boolean, managesTeamOnClock: boolean): boolean {
  if (isAdmin) return status === 'live' || status === 'paused';
  return status === 'live' && managesTeamOnClock;
}

/** What the draft room tells the person looking at it. */
export function turnNote(o: { status: string; isAdmin: boolean; mine: boolean; onClock: boolean }): string {
  if (o.status === 'complete') return 'The draft is complete.';
  if (o.status === 'setup') return 'The draft hasn’t started yet.';
  if (o.mine && o.status === 'live') return 'You’re on the clock. Make your pick below.';
  if (o.isAdmin && o.onClock) return o.status === 'paused' ? 'The draft is paused. You can still enter the pick for the team on the clock.' : 'You can enter the pick for the team on the clock.';
  if (o.status === 'paused') return 'The draft is paused.';
  return 'Waiting for your turn. The buttons turn on when you are on the clock.';
}

// ---------------------------------------------------------------------------------------------
// People: the same player twice
// ---------------------------------------------------------------------------------------------

export interface Person {
  prospectId?: number | null;
  playerId?: number | null;
  name: string;
  birthdate?: string | null;
}

/** The same person: the same prospect or player, or the same name with birth dates that agree (or one unknown). */
export function samePerson(a: Person, b: Person): boolean {
  if (a.prospectId && b.prospectId && a.prospectId === b.prospectId) return true;
  if (a.playerId && b.playerId) return a.playerId === b.playerId;
  return !!words(a.name) && words(a.name) === words(b.name) && (!a.birthdate || !b.birthdate || a.birthdate === b.birthdate);
}

/**
 * The player profile a prospect is, from the league's players with the same name: the one whose
 * birth date matches, or the only one whose birth date doesn't disagree. Null when none or several.
 */
export function matchPlayer<P extends { birthdate: string | null }>(birthdate: string | null, sameName: P[]): P | null {
  const fits = sameName.filter(p => !birthdate || !p.birthdate || p.birthdate === birthdate);
  const exact = birthdate ? fits.filter(p => p.birthdate === birthdate) : [];
  if (exact.length === 1) return exact[0];
  return fits.length === 1 ? fits[0] : null;
}
