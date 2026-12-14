// The game sheet as the scoring console sees it: the game, its events, shots, lineups and
// sign-offs, plus the rules and rosters it is checked against. Plain data (numbers for times), so
// the same shapes travel to the browser, sit in its offline queue and come back. Nothing here
// touches the database: see server.ts for that.

import type { RosterLimits } from '@/lib/hockey/roster-rules';
import type { TrackedInput } from '@/lib/hockey/stat-catalog';

export type EventType = 'goal' | 'penalty' | 'goalie' | 'timeout';
export type Strength = 'EV' | 'PP' | 'SH' | 'EN' | 'PS';
export type FinalType = 'REG' | 'OT' | 'SO';
export type ClockMode = 'run' | 'arena';
export type SignSide = 'away' | 'home' | 'referee';

export const STRENGTHS: Strength[] = ['EV', 'PP', 'SH', 'EN', 'PS'];
export const STRENGTH_LABEL: Record<Strength, string> = {
  EV: 'Even strength', PP: 'Power play', SH: 'Short-handed', EN: 'Empty net', PS: 'Penalty shot',
};

export interface SheetGame {
  id: number;
  leagueId: number;
  seasonId: number;
  gameType: string;
  status: string; // scheduled | live | final | postponed | cancelled
  period: number;
  intermission: boolean;
  clockMode: ClockMode;
  clockRemainingMs: number | null;
  clockRunning: boolean;
  /** ms since the epoch */
  clockStartedAt: number | null;
  homeTeamId: number;
  awayTeamId: number;
  homeScore: number;
  awayScore: number;
  finalType: FinalType | null;
  soWinnerTeamId: number | null;
  attendance: number | null;
  notes: string | null;
  /** the officials as the scorekeeper wrote them: a change on the night, or the names when no crew is assigned */
  officials: string | null;
  star1Id: number | null;
  star2Id: number | null;
  star3Id: number | null;
  /** the referee signed the sheet (ms since the epoch) */
  officialAt: number | null;
  version: number;
}

export interface SheetEvent {
  /** negative: not saved yet (the console's optimistic copy, or a row about to be inserted) */
  id: number;
  type: EventType;
  teamId: number;
  period: number;
  /** seconds into the period */
  elapsed: number;
  playerId: number | null;
  assist1Id: number | null;
  assist2Id: number | null;
  strength: Strength | null;
  penaltyClassId: number | null;
  infraction: string | null;
  pim: number | null;
  servedById: number | null;
  /** the penalty this one came with (the league's connected penalties): deleted and moved with it */
  linkedToId: number | null;
  note: string | null;
}

export interface OnIceRow {
  eventId: number;
  teamId: number;
  playerId: number;
}

export interface ShotRow {
  teamId: number;
  period: number;
  shots: number;
}

export interface LineupRow {
  teamId: number;
  playerId: number;
  /** the number worn in this game */
  number: string | null;
  starter: boolean;
}

export interface PlayerStatRow {
  playerId: number;
  teamId: number;
  shots: number | null;
  toiSeconds: number | null;
  hits: number | null;
  blocks: number | null;
  faceoffsWon: number | null;
  faceoffsLost: number | null;
  takeaways: number | null;
  giveaways: number | null;
}

export interface ShootoutRow {
  id: number;
  teamId: number;
  /** 1, 2, 3... for each team */
  round: number;
  shooterId: number | null;
  goalieId: number | null;
  scored: boolean;
}

export interface SignoffRow {
  side: SignSide;
  name: string;
  title: string | null;
  /** SVG path data drawn on the screen; empty: a typed name */
  signature: string | null;
  signedAt: number;
}

/** shot: on goal | goal | miss: wide or over the net | block: blocked on its way */
export type SpotKind = 'shot' | 'goal' | 'miss' | 'block';
export const SPOT_KINDS: SpotKind[] = ['shot', 'goal', 'miss', 'block'];

/**
 * Where a shot came from, for a league that records them (settings.shotMap; saved in
 * shot_locations). On the half of the ice the shooting team attacks: x from 0 at the centre red
 * line to 1000 at the end boards (the goal line at about 890), y from 0 to 1000 across the ice,
 * left to right as the shooter faces the net.
 */
export interface ShotSpot {
  /** negative: not saved yet */
  id: number;
  teamId: number;
  /** the shooter, when the scorekeeper picked one */
  playerId: number | null;
  /** the goal it was scored on (a 'goal' spot): moved and deleted with it */
  eventId: number | null;
  period: number;
  /** seconds into the period; null when the console doesn't run the clock */
  elapsed: number | null;
  x: number;
  y: number;
  kind: SpotKind;
}

export interface Sheet {
  game: SheetGame;
  events: SheetEvent[];
  onIce: OnIceRow[];
  shots: ShotRow[];
  lineup: LineupRow[];
  pstats: PlayerStatRow[];
  shootout: ShootoutRow[];
  signoffs: SignoffRow[];
  /** where shots came from (missing in a copy a device kept from before shot locations) */
  spots?: ShotSpot[];
}

/** A player on either team's roster for the game's season. */
export interface RosterPlayer {
  playerId: number;
  teamId: number;
  firstName: string;
  lastName: string;
  /** the roster number (the lineup can override it for one game) */
  number: string | null;
  position: string;
  status: string; // active | ap | injured | suspended | inactive | released | traded
  letter: string | null;
  /** serving a suspension in this game */
  suspended: boolean;
  /** for the league's overage limit (missing in a copy a device kept from before roster limits) */
  birthdate?: string | null;
  /** an import player, for the league's import limit */
  isImport?: boolean;
}

export interface PenaltyClassLite {
  id: number;
  name: string;
  minutes: number;
  powerPlay: boolean;
  review: boolean;
  active: boolean;
}

export interface PenaltyTypeLite {
  name: string;
  classId: number | null;
  active: boolean;
}

/** What the sheet is checked against; the same on the server and in the console. */
export interface SheetRules {
  /** regulation periods */
  regulation: number;
  /** seconds in each period: index 1 is the first period (index 0 unused) */
  periodLengths: number[];
  /** ties are decided by a shootout in this game (never in the playoffs) */
  shootout: boolean;
  classes: PenaltyClassLite[];
  types: PenaltyTypeLite[];
  /** what the league's player stats ask of the scorekeeper (Office → Rules → Player stats) */
  stats: SheetStats;
  /** penalties that come with others (Office → Rules → Penalties) */
  links: SheetPenaltyLink[];
  /** the league's limits on the players dressed (missing in older copies: no limits) */
  lineup?: SheetLineupRules;
  /** the league records where shots come from (Office → Rules → Player stats) */
  shotMap?: boolean;
}

/** The league's roster limits as they apply to one game's lineups. */
export interface SheetLineupRules {
  limits: RosterLimits;
  /** the calendar year the season starts, for overage players */
  startYear: number;
}

/**
 * A penalty that comes with another: the infraction (any, when null) called at the length (any,
 * when null) also gives the add* penalty, such as a game misconduct with a fighting major.
 */
export interface SheetPenaltyLink {
  infraction: string | null;
  classId: number | null;
  addClassId: number;
  /** null: the same infraction as the penalty called */
  addInfraction: string | null;
}

export interface SheetStats {
  /** the numbers typed in for each player, in the Players tab's column order */
  inputs: TrackedInput[];
  /** plus/minus is shown, so goals ask who was on the ice */
  plusMinus: boolean;
}

export interface ConsoleTeam {
  id: number;
  city: string;
  name: string;
  abbr: string;
  primaryColor: string;
  secondaryColor: string;
  logoKey: string | null;
}

export interface ConsolePerms {
  /** full: scores the game | signoff: a team manager signing the final game sheet */
  mode: 'full' | 'signoff';
  /** may reopen a final game */
  reopen: boolean;
  /** the league office (league admin or platform admin) */
  office: boolean;
  /** may add players to each team for this game */
  roster: Record<number, boolean>;
}

/** An incident report sent about the game: what it is about, never what it says. */
export interface ConsoleReport {
  id: number;
  kind: string;
  /** "Alex Roy (HAW)", "Hometown Hawks", "the game" */
  about: string;
  teamId: number | null;
  reporter: string;
  /** ms since the epoch */
  at: number;
}

/** Someone serving a suspension in this game. */
export interface ConsoleSuspension {
  teamId: number;
  playerId: number | null;
  staffId: number | null;
  /** "Alex Roy", "Sam Lee (Coach)" */
  who: string;
  /** "Game 2 of 3", "Through Jan 4, 2027" */
  note: string;
  /** the infraction */
  why: string;
}

/** A player in the lineup a team sent before the game. */
export interface SubmittedPlayer {
  playerId: number;
  number: string | null;
  starter: boolean;
  letter: 'C' | 'A' | null;
}

/** The lineup a team sent from the office for this game (lineup_submissions). */
export interface ConsoleSubmission {
  teamId: number;
  players: SubmittedPlayer[];
  /** the team's note for the scorekeeper */
  note: string | null;
  /** who sent it ("Cole Coach") */
  by: string;
  /** when it was sent (ms since the epoch) */
  at: number;
  /** when the scorekeeper put it on the game sheet (ms), and who did */
  appliedAt: number | null;
  appliedBy: string | null;
}

/** A team's staff member (an incident report can be about them). */
export interface ConsoleStaff {
  id: number;
  teamId: number;
  name: string;
  role: string | null;
}

/** Everything the console page needs, as the server last saw it. */
export interface ConsoleState {
  sheet: Sheet;
  rules: SheetRules;
  roster: RosterPlayer[];
  /** the goalie who starts unless the scorekeeper picks another */
  defaultStarters: Record<number, number | null>;
  home: ConsoleTeam;
  away: ConsoleTeam;
  league: { id: number; slug: string; name: string; shortName: string | null; abbreviation: string; timezone: string };
  info: { date: string; time: string | null; venueName: string | null; gameNumber: string | null; seasonName: string };
  crew: { officialId: number; name: string; role: string; number: string | null }[];
  perms: ConsolePerms;
  /** both teams' staff */
  staff: ConsoleStaff[];
  /** serving a suspension in this game (players and staff) */
  suspensions: ConsoleSuspension[];
  /** incident reports sent about this game (a team manager sees the ones they sent) */
  reports: ConsoleReport[];
  /** why this person can't send an incident report from here (null: they can) */
  reportLock: string | null;
  /** affiliate (AP) players: games already played for the team this season, not counting this one */
  apGames: Record<number, number>;
  /** the league's limit on games for an affiliate player (null: none) */
  apLimit: number | null;
  /** lineups the teams sent for this game (Office → Lineups); missing in older copies */
  submissions?: ConsoleSubmission[];
  /** the server's clock when it sent this (ms), to line the console's clock up with it */
  serverNow: number;
}

/** What the reducer needs besides the sheet: rules, rosters, the time, new ids. */
export interface ReduceContext {
  rules: SheetRules;
  roster: RosterPlayer[];
  defaultStarters: Record<number, number | null>;
  /** ms since the epoch */
  now: number;
  /** an id for a new row (negative until it is saved) */
  newId: () => number;
}

/** What a command did, for the live pages, alerts and recaps. */
export interface Effect {
  kind: 'start' | 'goal' | 'penalty' | 'period_end' | 'final' | 'unfinal' | 'edit';
  eventId?: number | null;
}

/** How a change shows on scoreboards: score | clock | event | status | shots | edit */
export type ChangeKind = 'score' | 'clock' | 'event' | 'status' | 'shots' | 'edit';
