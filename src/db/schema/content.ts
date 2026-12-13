// Content the site writes or keeps: game recaps, season awards.
import { boolean, index, integer, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './_helpers';
import { leagues } from './leagues';
import { games, news, players, seasons, teams } from './hockey';
import { users } from './platform';

/** The story the site wrote about a final game. newsId empty: the office deleted it (not rewritten). */
export const recaps = pgTable('recaps', {
  gameId: integer().primaryKey().references(() => games.id, { onDelete: 'cascade' }),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  newsId: integer().references(() => news.id, { onDelete: 'set null' }),
  hash: text().notNull(),
  facts: jsonb().notNull(),
  writer: text().notNull().default('template'), // template | claude
  note: text(),
  madeAt: createdAt(),
  updatedAt: ts().notNull().defaultNow(),
}, t => [index('recaps_news_idx').on(t.newsId)]);

/** auto: what the stats decide it by; empty: the office names the winner. */
export const awardTypes = pgTable('award_types', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  description: text(),
  auto: text(),
  winner: text().notNull().default('player'), // player | team | person
  sortOrder: integer().notNull().default(0),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
}, t => [index('award_types_league_idx').on(t.leagueId)]);

export const awards = pgTable('awards', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  awardTypeId: integer().notNull().references(() => awardTypes.id, { onDelete: 'cascade' }),
  playerId: integer().references(() => players.id, { onDelete: 'cascade' }),
  teamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  personName: text(),
  note: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('awards_season_idx').on(t.seasonId), index('awards_player_idx').on(t.playerId)]);
