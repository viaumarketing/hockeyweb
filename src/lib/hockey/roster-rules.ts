// The roster limits a league sets (settings.roster): players and goalies on a roster, overage and
// import players, and the skaters and goalies dressed for a game. Pure, so the office's roster page,
// the player form and the scoring console all check the same way.
import type { LeagueSettings } from '@/db/schema/types';

export interface RosterLimits {
  maxPlayers: number | null;
  maxGoalies: number | null;
  maxOverage: number | null;
  /** a player who turns this age, or older, in the calendar year the season starts is overage */
  overageAge: number | null;
  maxImports: number | null;
  maxDressedSkaters: number | null;
  maxDressedGoalies: number | null;
  /** warn: the office and the console see the problem | block: they can't go over */
  enforce: 'warn' | 'block';
}

export const NO_LIMITS: RosterLimits = {
  maxPlayers: null, maxGoalies: null, maxOverage: null, overageAge: null, maxImports: null,
  maxDressedSkaters: null, maxDressedGoalies: null, enforce: 'warn',
};

const limit = (v: unknown, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

export function resolveRosterLimits(s: LeagueSettings['roster'] | null | undefined): RosterLimits {
  const x = s || {};
  return {
    maxPlayers: limit(x.maxPlayers, 200),
    maxGoalies: limit(x.maxGoalies, 50),
    maxOverage: limit(x.maxOverage, 200),
    overageAge: limit(x.overageAge, 99) || null,
    maxImports: limit(x.maxImports, 200),
    maxDressedSkaters: limit(x.maxDressedSkaters, 60),
    maxDressedGoalies: limit(x.maxDressedGoalies, 10),
    enforce: x.enforce === 'block' ? 'block' : 'warn',
  };
}

/** Any limit set at all. */
export const hasRosterLimits = (l: RosterLimits): boolean =>
  [l.maxPlayers, l.maxGoalies, l.maxImports, l.maxDressedSkaters, l.maxDressedGoalies].some(v => v !== null)
  || (l.maxOverage !== null && l.overageAge !== null);

/** The calendar year a season starts: its start date, else the first year in its name ("2026-27"). */
export function seasonStartYear(season: { startDate?: string | null; name?: string | null }, today: Date = new Date()): number {
  const fromDate = Number(String(season.startDate || '').slice(0, 4));
  if (fromDate > 1900) return fromDate;
  const m = /(19|20)\d{2}/.exec(season.name || '');
  return m ? Number(m[0]) : today.getFullYear();
}

/** Overage this season: turns overageAge or older in the calendar year the season starts. */
export function isOverage(birthdate: string | null | undefined, startYear: number, overageAge: number | null): boolean {
  if (!overageAge || !birthdate) return false;
  const y = Number(String(birthdate).slice(0, 4));
  return y > 1900 && startYear - y >= overageAge;
}

/** Roster statuses that count against the roster limits (an AP call-up, inactive, released or traded player doesn't). */
export const COUNTED_STATUSES: readonly string[] = ['active', 'injured', 'suspended'];

export interface RosterPlayerLike {
  playerId: number;
  position: string;
  birthdate?: string | null;
  isImport?: boolean | null;
  /** roster status; empty: counted */
  status?: string | null;
}

export type RosterProblemKind = 'players' | 'goalies' | 'overage' | 'imports' | 'dressedSkaters' | 'dressedGoalies';

export interface RosterProblem {
  kind: RosterProblemKind;
  count: number;
  limit: number;
  /** "23 players on the roster: the limit is 22" */
  message: string;
  /** the players the limit counts (overage and import players) */
  playerIds: number[];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function over(kind: RosterProblemKind, ids: number[], max: number | null, what: (n: number) => string): RosterProblem[] {
  if (max === null || ids.length <= max) return [];
  return [{ kind, count: ids.length, limit: max, message: `${what(ids.length)}: the limit is ${max}`, playerIds: ids }];
}

/** A team's roster against the limits: one problem for each limit it is over. */
export function rosterProblems(roster: RosterPlayerLike[], limits: RosterLimits, startYear: number): RosterProblem[] {
  const counted = roster.filter(r => !r.status || COUNTED_STATUSES.includes(r.status));
  const ids = (f: (r: RosterPlayerLike) => boolean) => counted.filter(f).map(r => r.playerId);
  return [
    ...over('players', ids(() => true), limits.maxPlayers, n => `${plural(n, 'player', 'players')} on the roster`),
    ...over('goalies', ids(r => r.position === 'G'), limits.maxGoalies, n => `${plural(n, 'goalie', 'goalies')} on the roster`),
    ...(limits.overageAge ? over('overage', ids(r => isOverage(r.birthdate, startYear, limits.overageAge)), limits.maxOverage,
      n => `${plural(n, 'overage player', 'overage players')} on the roster`) : []),
    ...over('imports', ids(r => !!r.isImport), limits.maxImports, n => `${plural(n, 'import player', 'import players')} on the roster`),
  ];
}

/** The problems adding (or reactivating) this player would cause: the limits the roster would newly go over, or further over. */
export function problemsIfAdded(roster: RosterPlayerLike[], player: RosterPlayerLike, limits: RosterLimits, startYear: number): RosterProblem[] {
  const without = roster.filter(r => r.playerId !== player.playerId);
  const before = new Map(rosterProblems(without, limits, startYear).map(p => [p.kind, p.count]));
  return rosterProblems([...without, { ...player, status: player.status && COUNTED_STATUSES.includes(player.status) ? player.status : 'active' }], limits, startYear)
    .filter(p => p.count > (before.get(p.kind) ?? p.limit));
}

/** The players dressed for one team in a game against the limits; overage and import limits count the dressed players too. */
export function lineupProblems(dressed: RosterPlayerLike[], limits: RosterLimits, startYear: number): RosterProblem[] {
  const ids = (f: (r: RosterPlayerLike) => boolean) => dressed.filter(f).map(r => r.playerId);
  return [
    ...over('dressedSkaters', ids(r => r.position !== 'G'), limits.maxDressedSkaters, n => `${plural(n, 'skater', 'skaters')} dressed`),
    ...over('dressedGoalies', ids(r => r.position === 'G'), limits.maxDressedGoalies, n => `${plural(n, 'goalie', 'goalies')} dressed`),
    ...(limits.overageAge ? over('overage', ids(r => isOverage(r.birthdate, startYear, limits.overageAge)), limits.maxOverage,
      n => `${plural(n, 'overage player', 'overage players')} dressed`) : []),
    ...over('imports', ids(r => !!r.isImport), limits.maxImports, n => `${plural(n, 'import player', 'import players')} dressed`),
  ];
}
