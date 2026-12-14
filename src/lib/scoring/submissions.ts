// Lineups the teams send before their games (settings.lineups, Office → Lineups; saved in
// lineup_submissions): when a team may still send or change one, what a lineup must hold, and what
// the scoring console does with it. Pure, so the office's lineup page, its server action and the
// console check the same way.
import type { LineupPlayer } from '@/db/schema/types';
import type { RosterLimits, RosterProblem } from '@/lib/hockey/roster-rules';
import { dressedProblems, limitText } from './limits';
import type { ConsoleSubmission, LineupRow, RosterPlayer } from './types';

export const DEFAULT_LOCK_MINUTES = 30;
export const MAX_LOCK_MINUTES = 24 * 60;
export const NOTE_MAX = 500;

export interface LineupSettings {
  /** team managers send their lineup from the office */
  teams: boolean;
  /** lineups lock this many minutes before the start */
  lockMinutes: number;
}

export function lineupSettings(raw: { teams?: boolean; lockMinutes?: number } | null | undefined): LineupSettings {
  const m = raw?.lockMinutes == null ? Number.NaN : Math.floor(Number(raw.lockMinutes));
  return {
    teams: raw?.teams === true,
    lockMinutes: Number.isFinite(m) && m >= 0 && m <= MAX_LOCK_MINUTES ? m : DEFAULT_LOCK_MINUTES,
  };
}

/** "30 minutes", "1 hour", "90 minutes", "2 hours" */
export function minutesText(n: number): string {
  if (n >= 60 && n % 60 === 0) return n === 60 ? '1 hour' : `${n / 60} hours`;
  return n === 1 ? '1 minute' : `${n} minutes`;
}

export interface LockGame {
  status: string;
  /** the scheduled start (ms); null when the game has no start time */
  startsAt: number | null;
  /** the game's day is over (a game without a start time locks then) */
  dayPassed?: boolean;
}

export interface LineupLock {
  locked: boolean;
  /** why the lineup can't be sent or changed now */
  reason: string | null;
  /** when it locks (ms), for a game with a start time */
  lockAt: number | null;
}

/**
 * Whether a team can still send (or send again) its lineup for a game: not once the scorekeeper has
 * used it, the game has started or is over, nor from lockMinutes before the start.
 */
export function lineupLock(game: LockGame, appliedAt: number | null, lockMinutes: number, now: number): LineupLock {
  const lockAt = game.startsAt == null ? null : game.startsAt - lockMinutes * 60_000;
  let reason: string | null = null;
  if (game.status === 'cancelled') reason = 'This game was cancelled.';
  else if (game.status === 'postponed') reason = 'This game is postponed. Send the lineup once the league office gives it a new date.';
  else if (game.status === 'final') reason = 'This game is over.';
  else if (game.status === 'live') reason = 'This game has started: the scorekeeper changes the lineup now.';
  else if (appliedAt != null) reason = 'The scorekeeper has put this lineup on the game sheet. Ask the scorekeeper for any change.';
  else if (lockAt != null && now >= lockAt) {
    reason = lockMinutes ? `Lineups lock ${minutesText(lockMinutes)} before the game starts.` : 'Lineups lock when the game starts.';
  } else if (lockAt == null && game.dayPassed) reason = 'This game’s day has passed.';
  return { locked: reason != null, reason, lockAt };
}

// ---------------------------------------------------------------------------------------------
// What a team sends
// ---------------------------------------------------------------------------------------------

/** A player on the team's season roster, as the lineup page offers them. */
export interface PickPlayer {
  playerId: number;
  firstName: string;
  lastName: string;
  position: string;
  /** the roster number */
  number: string | null;
  /** roster status: active, ap, injured, suspended, inactive, released, traded */
  status: string;
  /** serving a suspension in this game */
  suspended: boolean;
  birthdate?: string | null;
  isImport?: boolean;
}

export interface LineupDraft {
  players: { playerId: number; number: string | null; letter: 'C' | 'A' | null }[];
  starterId: number | null;
  note: string | null;
}

export interface LineupCheck {
  /** what stops it from being sent */
  errors: string[];
  /** the roster limits it goes over (in errors too when the league blocks) */
  problems: RosterProblem[];
  /** the lineup as saved */
  players: LineupPlayer[];
  note: string | null;
}

const OFF_ROSTER = ['released', 'traded'];
const fullName = (p: PickPlayer) => `${p.firstName} ${p.lastName}`;

/** A jersey number as typed ("#9" is 9): one to three digits; false when it isn't one. */
export function jerseyNumber(v: string | null | undefined): string | null | false {
  const s = String(v ?? '').trim().replace(/^#\s*/, '');
  if (!s) return null;
  return /^\d{1,3}$/.test(s) ? s : false;
}

/**
 * A team's lineup checked against its roster and the league's limits: every player on the roster
 * and not suspended, numbers of one to three digits worn once, a starting goalie among the goalies
 * who dress, one captain and two alternates (three without a captain).
 */
export function checkLineup(draft: LineupDraft, roster: PickPlayer[], limits: { limits: RosterLimits; startYear: number }): LineupCheck {
  const errors: string[] = [];
  const players: LineupPlayer[] = [];
  const picked: PickPlayer[] = [];
  const seen = new Set<number>();
  const byNumber = new Map<string, PickPlayer[]>();
  for (const x of draft.players) {
    if (seen.has(x.playerId)) continue;
    seen.add(x.playerId);
    const r = roster.find(p => p.playerId === x.playerId);
    if (!r || OFF_ROSTER.includes(r.status)) {
      errors.push(r ? `${fullName(r)} is no longer on the team’s roster.` : 'A player in this lineup is no longer on the team’s roster. Reload the page.');
      continue;
    }
    if (r.suspended) errors.push(`${fullName(r)} is serving a suspension in this game.`);
    const num = jerseyNumber(x.number);
    if (num === false) errors.push(`${fullName(r)}: a jersey number is one to three digits.`);
    else if (num) byNumber.set(num, [...(byNumber.get(num) ?? []), r]);
    picked.push(r);
    players.push({ playerId: r.playerId, number: num || null, starter: false, letter: x.letter === 'C' || x.letter === 'A' ? x.letter : null });
  }
  if (!players.length && !errors.length) errors.push('Choose the players who dress for this game.');
  for (const [num, list] of byNumber) {
    if (list.length > 1) errors.push(`#${num} is on ${list.map(fullName).join(' and ')}: each player wears a different number.`);
  }

  const goalies = picked.filter(p => p.position === 'G');
  if (draft.starterId) {
    const g = goalies.find(p => p.playerId === draft.starterId);
    if (!g) errors.push('The starting goalie has to be one of the goalies who dress.');
    else players.find(p => p.playerId === g.playerId)!.starter = true;
  } else if (goalies.length) {
    errors.push('Choose the starting goalie.');
  }

  const cs = players.filter(p => p.letter === 'C').length;
  const as = players.filter(p => p.letter === 'A').length;
  if (cs > 1) errors.push('Only one player wears the C.');
  if (as > (cs ? 2 : 3)) errors.push('A team has two alternates with a captain, or three without one.');

  const note = String(draft.note ?? '').trim();
  if (note.length > NOTE_MAX) errors.push(`Keep the note to ${NOTE_MAX} characters.`);

  const problems = dressedProblems(limits, picked);
  if (limits.limits.enforce === 'block') {
    for (const p of problems) errors.push(`${limitText(p)}: this lineup has ${p.count}.`);
  }
  return { errors, problems, players, note: note ? note.slice(0, NOTE_MAX) : null };
}

// ---------------------------------------------------------------------------------------------
// At the console
// ---------------------------------------------------------------------------------------------

export interface SubmissionPlan {
  /** the lineup.set the console sends */
  players: { playerId: number; number: string | null }[];
  starterId: number | null;
  /** players left out, and why */
  skipped: { playerId: number; reason: string }[];
  /** affiliate players at or over the league's limit (the scorekeeper confirms) */
  apOver: number[];
}

/**
 * What "Use this lineup" puts on the game sheet: the team's players with the numbers it sent, less
 * anyone who can't dress now (off the roster, suspended, dressed for the other team).
 */
export function submissionPlan(
  sub: Pick<ConsoleSubmission, 'teamId' | 'players'>, roster: RosterPlayer[], lineup: LineupRow[],
  ap: { games: Record<number, number>; limit: number | null },
): SubmissionPlan {
  const out: SubmissionPlan = { players: [], starterId: null, skipped: [], apOver: [] };
  const seen = new Set<number>();
  for (const x of sub.players) {
    if (seen.has(x.playerId)) continue;
    seen.add(x.playerId);
    const r = roster.find(p => p.playerId === x.playerId && p.teamId === sub.teamId);
    const dressedHere = lineup.some(l => l.teamId === sub.teamId && l.playerId === x.playerId);
    if (lineup.some(l => l.teamId !== sub.teamId && l.playerId === x.playerId)) {
      out.skipped.push({ playerId: x.playerId, reason: 'is dressed for the other team' });
      continue;
    }
    if (!r && !dressedHere) {
      out.skipped.push({ playerId: x.playerId, reason: 'is no longer on the team’s roster' });
      continue;
    }
    if (r?.suspended && !dressedHere) {
      out.skipped.push({ playerId: x.playerId, reason: 'is serving a suspension in this game' });
      continue;
    }
    const num = jerseyNumber(x.number);
    out.players.push({ playerId: x.playerId, number: num || (r?.number ?? null) });
    if (x.starter) out.starterId = x.playerId;
    if (r?.status === 'ap' && ap.limit && (ap.games[x.playerId] ?? 0) >= ap.limit) out.apOver.push(x.playerId);
  }
  return out;
}

/** "18 skaters · 2 goalies" */
export function lineupSummary(players: { playerId: number }[], roster: Pick<RosterPlayer, 'playerId' | 'position'>[]): string {
  const g = players.filter(p => roster.find(r => r.playerId === p.playerId)?.position === 'G').length;
  const s = players.length - g;
  return `${s} ${s === 1 ? 'skater' : 'skaters'} · ${g} ${g === 1 ? 'goalie' : 'goalies'}`;
}
