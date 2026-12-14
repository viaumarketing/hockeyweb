// Content the site writes or keeps: game recaps, season awards, players of the week and month.
import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './_helpers';
import type { StarLine } from './types';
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

/**
 * Players of the week (Monday to Sunday) and of the month: a forward, a defenceman, a rookie and a
 * goalie, picked from the period's stats. The site shows them once the league approves them
 * (approvedAt). auto: still the stats' pick; the office has not swapped in another player.
 */
export const starPicks = pgTable('star_picks', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  period: text().notNull(), // week | month
  startsOn: date().notNull(),
  endsOn: date().notNull(),
  slot: text().notNull(), // forward | defence | rookie | goalie
  /** empty: the office left this pick out */
  playerId: integer().references(() => players.id, { onDelete: 'cascade' }),
  teamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  line: jsonb().$type<StarLine>(),
  auto: boolean().notNull().default(true),
  approvedAt: ts(),
  approvedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: ts().notNull().defaultNow(),
}, t => [
  uniqueIndex('star_picks_slot_uq').on(t.leagueId, t.period, t.startsOn, t.slot),
  index('star_picks_season_idx').on(t.seasonId, t.period),
  index('star_picks_player_idx').on(t.playerId),
]);

/**
 * Images in a league's media library: uploaded there, or with a story, a logo or a sponsor.
 * Files are stored under a hash of their content, so the same image uploaded twice is one file.
 */
export const mediaFiles = pgTable('media_files', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  key: text().notNull(),
  /** the file's name when it was uploaded */
  name: text().notNull(),
  contentType: text().notNull(),
  size: integer().notNull(),
  /** what the picture shows, for screen readers */
  alt: text(),
  /** where it was uploaded: library | logo | news | sponsor */
  source: text().notNull().default('library'),
  uploadedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [uniqueIndex('media_files_key').on(t.leagueId, t.key), index('media_files_league_idx').on(t.leagueId, t.createdAt)]);
