// Discipline and officials: suspensions, the penalty review list, referees and linesmen,
// game crews, the signed game sheet and incident reports.
import {
  boolean, date, index, integer, pgTable, primaryKey, text,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './_helpers';
import { leagues } from './leagues';
import { gameEvents, games, players, seasons, staff, teams } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/** kind: games (the team's next N league games) | date (through endDate) | indefinite */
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
  status: text().notNull().default('active'), // active | lifted | rescinded
  endedAt: ts(),
  endNote: text(),
  public: boolean().notNull().default(true),
  notes: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('suspensions_league_idx').on(t.leagueId, t.status), index('suspensions_player_idx').on(t.playerId), index('suspensions_team_idx').on(t.teamId)]);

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

export const gameOfficials = pgTable('game_officials', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  officialId: integer().notNull().references(() => officials.id, { onDelete: 'cascade' }),
  role: text().notNull(),
  slot: integer().notNull().default(0),
}, t => [primaryKey({ columns: [t.gameId, t.officialId] }), index('game_officials_official_idx').on(t.officialId)]);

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
