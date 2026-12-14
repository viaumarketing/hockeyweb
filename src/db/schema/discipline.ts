// Discipline and officials: suspensions, the penalty review list, referees and linesmen,
// game crews, the signed game sheet and incident reports.
import { sql } from 'drizzle-orm';
import {
  boolean, date, index, integer, pgTable, primaryKey, text, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import { leagues } from './leagues';
import { gameEvents, games, penaltyClasses, players, seasons, staff, teams } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/**
 * A league's automatic suspensions. When a game ends, each of its penalties that matches a rule (the
 * penalty class, or the infraction by name; both given: both must match) is counted for the player
 * this season, every game type included. The count'th one, and each one after it, brings a
 * suspension: `games` games, plus `stepUp` more for each one past the count (kind indefinite: until
 * the office ends it). review: the suspension waits for the office (status pending) instead of
 * starting at once.
 */
export const suspensionRules = pgTable('suspension_rules', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  penaltyClassId: integer().references(() => penaltyClasses.id, { onDelete: 'cascade' }),
  infraction: text(),
  count: integer().notNull().default(1),
  kind: text().notNull().default('games'), // games | indefinite
  games: integer().notNull().default(1),
  stepUp: integer().notNull().default(0),
  review: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [index('suspension_rules_league_idx').on(t.leagueId)]);

/**
 * kind: games (the team's next N league games) | date (through endDate) | indefinite.
 * ruleId: made by an automatic rule for the penalty eventId (once per rule and penalty).
 */
export const suspensions = pgTable('suspensions', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  personType: text().notNull().default('player'), // player | staff | other
  playerId: integer().references(() => players.id, { onDelete: 'cascade' }),
  staffId: integer().references(() => staff.id, { onDelete: 'set null' }),
  personName: text().notNull(),
  personRole: text(),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  eventId: integer().references(() => gameEvents.id, { onDelete: 'set null' }),
  infraction: text().notNull(),
  kind: text().notNull().default('games'),
  games: integer(),
  startDate: date().notNull(),
  endDate: date(),
  servedAdjust: integer().notNull().default(0),
  status: text().notNull().default('active'), // active | pending (a rule's, for the office to confirm) | lifted | rescinded
  ruleId: integer().references(() => suspensionRules.id, { onDelete: 'set null' }),
  endedAt: ts(),
  endNote: text(),
  public: boolean().notNull().default(true),
  notes: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [
  index('suspensions_league_idx').on(t.leagueId, t.status), index('suspensions_player_idx').on(t.playerId), index('suspensions_team_idx').on(t.teamId),
  uniqueIndex('suspensions_rule_event_uq').on(t.ruleId, t.eventId).where(sql`${t.ruleId} is not null and ${t.eventId} is not null`),
]);

/** A traded player's suspension is served with the new team's games from fromDate. */
export const suspensionMoves = pgTable('suspension_moves', {
  suspensionId: integer().notNull().references(() => suspensions.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  fromDate: date().notNull(),
}, t => [primaryKey({ columns: [t.suspensionId, t.fromDate] })]);

/** Penalties the league looked at and decided needed no suspension. */
export const penaltyReviews = pgTable('penalty_reviews', {
  eventId: integer().primaryKey().references(() => gameEvents.id, { onDelete: 'cascade' }),
  decidedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  decidedAt: createdAt(),
  note: text(),
});

export const officials = pgTable('officials', {
  id: id(),
  leagueId: leagueRef(),
  firstName: text().notNull(),
  lastName: text().notNull(),
  role: text().notNull().default('referee'), // referee | linesman
  number: text(),
  email: text(),
  phone: text(),
  level: text(),
  notes: text(),
  active: boolean().notNull().default(true),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('officials_league_idx').on(t.leagueId)]);

/**
 * An official on a game's crew. fee: what the game pays them, in cents (empty: the league's fee for
 * the role and game type, settings.officiating); expenses: mileage and other costs, in cents.
 * paidAt: the office marked it paid.
 */
export const gameOfficials = pgTable('game_officials', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  officialId: integer().notNull().references(() => officials.id, { onDelete: 'cascade' }),
  role: text().notNull(),
  slot: integer().notNull().default(0),
  fee: integer(),
  expenses: integer(),
  paidAt: ts(),
  paidBy: integer().references(() => users.id, { onDelete: 'set null' }),
}, t => [primaryKey({ columns: [t.gameId, t.officialId] }), index('game_officials_official_idx').on(t.officialId)]);

/** Days an official can't work, marked by the official (from their account) or the office. */
export const officialBlackouts = pgTable('official_blackouts', {
  id: id(),
  leagueId: leagueRef(),
  officialId: integer().notNull().references(() => officials.id, { onDelete: 'cascade' }),
  startsOn: date().notNull(),
  endsOn: date().notNull(),
  note: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('official_blackouts_idx').on(t.officialId, t.startsOn)]);

/** The game sheet signed by a coach of each team and the referee (side: away | home | referee). */
export const gameSignoffs = pgTable('game_signoffs', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  side: text().notNull(),
  name: text().notNull(),
  title: text(),
  officialId: integer().references(() => officials.id, { onDelete: 'set null' }),
  staffId: integer().references(() => staff.id, { onDelete: 'set null' }),
  /** drawn on the screen, as SVG path data; empty: a typed name */
  signature: text(),
  signedAt: ts().notNull(),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
}, t => [primaryKey({ columns: [t.gameId, t.side] })]);

export const incidentReports = pgTable('incident_reports', {
  id: id(),
  leagueId: leagueRef(),
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  eventId: integer().references(() => gameEvents.id, { onDelete: 'set null' }),
  teamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  staffId: integer().references(() => staff.id, { onDelete: 'set null' }),
  personName: text(),
  kind: text().notNull(),
  body: text().notNull(),
  reporter: text().notNull(),
  officialId: integer().references(() => officials.id, { onDelete: 'set null' }),
  status: text().notNull().default('open'), // open | closed
  decision: text(),
  suspensionId: integer().references(() => suspensions.id, { onDelete: 'set null' }),
  decisionNote: text(),
  decidedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  decidedAt: ts(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('incident_reports_league_idx').on(t.leagueId, t.status), index('incident_reports_game_idx').on(t.gameId)]);
