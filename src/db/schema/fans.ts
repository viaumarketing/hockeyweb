// Fan voting: the player of the game, and ballots (an all-star team) with groups of picks.
import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { BallotGroup } from './types';
import { leagues } from './leagues';
import { games, players, seasons } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/** A fan's vote for the player of the game (settings.fanVote): one per account and game. */
export const gameFanVotes = pgTable('game_fan_votes', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  leagueId: leagueRef(),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, t => [primaryKey({ columns: [t.gameId, t.userId] }), index('game_fan_votes_player_idx').on(t.gameId, t.playerId)]);

/**
 * A ballot fans vote on, at /<league>/vote/<slug>: groups of picks (BallotGroup). listed: only the
 * players in ballot_candidates; otherwise any rostered player this season who fits the group. daily:
 * a fan may vote again each day (the league's time zone), else once. results: live | after (once it
 * closes) | office (never public).
 */
export const ballots = pgTable('ballots', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  slug: text().notNull(),
  title: text().notNull(),
  intro: text(),
  groups: jsonb().$type<BallotGroup[]>().notNull().default([]),
  listed: boolean().notNull().default(false),
  daily: boolean().notNull().default(false),
  results: text().notNull().default('after'),
  opensAt: ts(),
  closesAt: ts(),
  status: text().notNull().default('draft'), // draft | open | closed
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex('ballots_slug_uq').on(t.leagueId, t.slug)]);

export const ballotCandidates = pgTable('ballot_candidates', {
  ballotId: integer().notNull().references(() => ballots.id, { onDelete: 'cascade' }),
  groupId: text().notNull(),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  sortOrder: integer().notNull().default(0),
}, t => [primaryKey({ columns: [t.ballotId, t.groupId, t.playerId] })]);

/** A fan's ballot: picks by group id. day: when it was cast (one a day when daily, else one). */
export const ballotVotes = pgTable('ballot_votes', {
  id: id(),
  ballotId: integer().notNull().references(() => ballots.id, { onDelete: 'cascade' }),
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  day: date().notNull(),
  picks: jsonb().$type<Record<string, number[]>>().notNull().default({}),
  createdAt: createdAt(),
}, t => [uniqueIndex('ballot_votes_uq').on(t.ballotId, t.userId, t.day), index('ballot_votes_ballot_idx').on(t.ballotId)]);
