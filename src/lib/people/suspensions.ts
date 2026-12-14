// Suspensions for players and team staff, worked out from the schedule (pure: discipline.ts loads
// the rows). A suspension is served one of three ways:
//   games       the team's next N league games after the incident (the incident game never counts)
//   date        every game from the start date through the end date
//   indefinite  every game until the league lifts it
// Final games count as served; postponed, cancelled and exhibition games don't count at all, so
// nobody ticks games off by hand. A player traded mid-suspension serves the rest with the new team
// (suspension_moves). "Games served elsewhere" counts games the league already counted (another
// league's games, last season's playoffs). A suspension an automatic rule made for the office to
// confirm (status pending) covers no games until it is confirmed: the player may play meanwhile.
import { formatDay, zonedToUtc } from '@/lib/dates';

export type SuspensionKind = 'games' | 'date' | 'indefinite';
export type SuspensionState = 'upcoming' | 'active' | 'served' | 'lifted' | 'rescinded' | 'pending';

export const KINDS: Record<SuspensionKind, string> = { games: 'A number of games', date: 'Until a date', indefinite: 'Until the league lifts it' };
export const isKind = (k: unknown): k is SuspensionKind => k === 'games' || k === 'date' || k === 'indefinite';
export const STATE_LABEL: Record<SuspensionState, string> = {
  upcoming: 'Starts soon', active: 'Serving', served: 'Served', lifted: 'Lifted', rescinded: 'Rescinded', pending: 'To confirm',
};
/** Usual reasons, offered as suggestions (any text is allowed). */
export const REASONS = [
  'Match penalty', 'Game misconduct', 'Gross misconduct', 'Checking to the head', 'Abuse of officials', 'Fighting',
  'Instigator in the final five minutes', 'Leaving the bench', 'Spearing', 'Butt-ending', 'Kneeing', 'Boarding',
  'Checking from behind', 'Accumulated game misconducts', 'Conduct detrimental to the league', 'Under league review',
];

export interface SuspensionRow {
  id: number;
  teamId: number;
  playerId: number | null;
  staffId: number | null;
  personType: string;
  personName: string;
  personRole: string | null;
  gameId: number | null;
  eventId: number | null;
  infraction: string;
  kind: string;
  games: number | null;
  startDate: string;
  endDate: string | null;
  servedAdjust: number;
  status: string;
  endedAt: Date | null;
  endNote: string | null;
  public: boolean;
  seasonId: number | null;
  notes: string | null;
  createdAt: Date;
  /** the automatic rule that made it (suspension_rules), if one did */
  ruleId?: number | null;
}

/** A league game of a team, as the schedule has it. */
export interface ScheduleGame {
  id: number;
  date: string;
  time: string | null;
  status: string;
  startsAt?: Date | null;
}

export interface Move { teamId: number; fromDate: string }

export interface CoveredGame extends ScheduleGame {
  /** the team the game was served with */
  teamId: number;
  /** "game 2 of 3" */
  nth: number;
  served: boolean;
}

export interface Suspension extends SuspensionRow {
  state: SuspensionState;
  /** serving now, or starting soon */
  current: boolean;
  covered: CoveredGame[];
  served: number;
  remaining: number | null;
  /** "3 games", "Through Jan 4, 2027", "Indefinite" */
  lengthText: string;
  /** "1 of 3 served · 2 to go" */
  progressText: string;
  /** more games to serve than the schedule has left: the rest carry over (playoffs, next season) */
  carriesOver: boolean;
  /** the team it is served with now (after a trade: the new team) */
  servingTeamId: number;
  moves: Move[];
  /** "Alex Roy" or "Pat Moore (Assistant coach)" */
  who: string;
}

const order = (a: ScheduleGame, b: ScheduleGame) =>
  a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')) || a.id - b.id;

/**
 * Which games a suspension covers and how far along it is.
 * gamesByTeam: each team's league games from the earliest start date on (not postponed, cancelled
 * or exhibition), today: the league's date, tz: the league's time zone.
 */
export function computeSuspension(
  s: SuspensionRow, gamesByTeam: Map<number, ScheduleGame[]>, moves: Move[], today: string, tz: string,
): Suspension {
  // where it is served: the starting team, then each team the person was traded to (a move on the
  // start date replaces the first team)
  const segs = [{ teamId: s.teamId, from: s.startDate, to: null as string | null }, ...moves.map(m => ({ teamId: m.teamId, from: m.fromDate, to: null as string | null }))]
    .sort((a, b) => a.from.localeCompare(b.from));
  segs.forEach((x, i) => { x.to = segs[i + 1] ? segs[i + 1].from : null; });
  const seen = new Set<number>();
  const pool: Array<ScheduleGame & { teamId: number }> = [];
  for (const sg of segs) {
    for (const g of gamesByTeam.get(sg.teamId) || []) {
      if (g.date < sg.from || (sg.to && g.date >= sg.to) || g.id === s.gameId || seen.has(g.id)) continue;
      seen.add(g.id);
      pool.push({ ...g, teamId: sg.teamId });
    }
  }
  pool.sort(order);

  const games = Math.max(0, s.games || 0);
  const adjust = s.kind === 'games' ? Math.min(games, Math.max(0, s.servedAdjust || 0)) : 0;
  let covered: Array<ScheduleGame & { teamId: number }>;
  if (s.status === 'rescinded' || s.status === 'pending') covered = [];
  else if (s.kind === 'games') covered = pool.slice(0, Math.max(0, games - adjust));
  else if (s.kind === 'date') covered = pool.filter(g => !s.endDate || g.date <= s.endDate);
  else covered = pool;
  // lifted early: only the games that started before the league lifted it
  if (s.status === 'lifted' && s.endedAt) {
    const ended = s.endedAt.getTime();
    covered = covered.filter(g => (g.startsAt ?? zonedToUtc(g.date, g.time, tz)).getTime() < ended);
  }
  const list: CoveredGame[] = covered.map((g, i) => ({ ...g, nth: i + 1 + adjust, served: g.status === 'final' }));

  const servedGames = list.filter(g => g.served).length;
  const served = servedGames + adjust;
  let state: SuspensionState;
  if (s.status === 'rescinded') state = 'rescinded';
  else if (s.status === 'pending') state = 'pending';
  else if (s.status === 'lifted') state = 'lifted';
  else if (s.kind === 'games') state = served >= games ? 'served' : s.startDate > today ? 'upcoming' : 'active';
  else if (s.kind === 'date') state = s.endDate && s.endDate < today ? 'served' : s.startDate > today ? 'upcoming' : 'active';
  else state = s.startDate > today ? 'upcoming' : 'active';

  const remaining = s.kind === 'games' ? Math.max(0, games - served) : null;
  const toPlay = list.filter(g => !g.served).length;
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
  const lengthText = s.kind === 'games' ? n(games, 'game')
    : s.kind === 'date' ? `Through ${formatDay(s.endDate, 'medium').replace(/^\w+, /, '')}` : 'Indefinite';
  let progressText: string;
  if (state === 'rescinded') progressText = 'Rescinded';
  else if (state === 'pending') progressText = 'Waiting for the office to confirm it';
  else if (state === 'lifted') progressText = `Lifted${s.kind === 'games' ? ` after ${served} of ${games}` : ''}`;
  else if (s.kind === 'games') progressText = state === 'served' ? `Served (${games} of ${games})` : `${served} of ${games} served · ${remaining} to go`;
  else if (s.kind === 'date') progressText = state === 'served' ? 'Served' : `${n(servedGames, 'game')} missed so far`;
  else progressText = `${n(servedGames, 'game')} missed so far · until the league lifts it`;
  const carriesOver = s.kind === 'games' && (state === 'active' || state === 'upcoming') && toPlay < (remaining ?? 0);

  return {
    ...s,
    state,
    current: state === 'active' || state === 'upcoming',
    covered: list,
    served,
    remaining,
    lengthText,
    progressText,
    carriesOver,
    servingTeamId: segs[segs.length - 1].teamId,
    moves: segs.slice(1).map(x => ({ teamId: x.teamId, fromDate: x.from })),
    who: s.personType === 'staff' && s.personRole ? `${s.personName} (${s.personRole})` : s.personName,
  };
}

/** One line for a game sheet: "Game 2 of 3", "Through Jan 4, 2027", "Indefinite". */
export function gameNote(s: Suspension, nth: number): string {
  if (s.kind === 'games') return `Game ${nth} of ${s.games}`;
  return s.lengthText;
}

/** A penalty the league should look at: a length or infraction marked for review, the
 *  misconducts, or more minutes than the league's review threshold. */
export function flaggedPenalty(e: { infraction?: string | null; pim?: number | null }, markedForReview: boolean, reviewMinutes: number): boolean {
  if (markedForReview) return true;
  if (/\b(match|game misconduct|gross misconduct)\b/i.test(e.infraction || '')) return true;
  return reviewMinutes > 0 && (e.pim || 0) >= reviewMinutes;
}

export const REPORT_KINDS = [
  'Match penalty', 'Game misconduct', 'Abuse of officials', 'Fighting', 'Injury on a hit', 'Bench or spectator conduct', 'Other',
];
export const REPORT_DECISIONS: Record<string, string> = {
  suspension: 'Suspension given', warning: 'Warning sent', none: 'No further action',
};
