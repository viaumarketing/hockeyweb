// Tables of the scoring console beyond the core game sheet (games, game_events, game_shots...).
// While in development their SQL is in drizzle/pending/scoring.sql.
import { boolean, index, integer, pgTable, smallint } from 'drizzle-orm/pg-core';
import { createdAt, id } from './_helpers';
import { leagues } from './leagues';
import { games, players, teams } from './hockey';

/** A game's shootout, one row per attempt: round 1, 2, 3 for each team, then sudden death. */
export const shootoutAttempts = pgTable('shootout_attempts', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  round: smallint().notNull(),
  shooterId: integer().references(() => players.id, { onDelete: 'set null' }),
  /** the goalie it was taken on */
  goalieId: integer().references(() => players.id, { onDelete: 'set null' }),
  scored: boolean().notNull().default(false),
  createdAt: createdAt(),
}, t => [index('shootout_attempts_game_idx').on(t.gameId)]);
