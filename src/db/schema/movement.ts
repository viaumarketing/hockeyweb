// Player movement: player lists (protected, affiliate, custom), the draft, trades and waivers.
import {
  boolean, date, index, integer, jsonb, pgTable, primaryKey, text, unique,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './_helpers';
import { leagues } from './leagues';
import { players, seasons, teams } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

export const playerLists = pgTable('player_lists', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  slug: text().notNull(),
  description: text(),
  kind: text().notNull().default('custom'), // protected | affiliate | custom
  maxSize: integer(),
  exclusive: boolean().notNull().default(true),
  public: boolean().notNull().default(false),
  teamEditable: boolean().notNull().default(true),
  locked: boolean().notNull().default(false),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
}, t => [unique('player_lists_slug').on(t.leagueId, t.slug)]);

/** A player already in the system (playerId) or an external player (the name fields). */
export const listEntries = pgTable('list_entries', {
  id: id(),
  leagueId: leagueRef(),
  listId: integer().notNull().references(() => playerLists.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  playerId: integer().references(() => players.id, { onDelete: 'cascade' }),
  firstName: text(),
  lastName: text(),
  position: text(),
  birthdate: date(),
  hometown: text(),
  currentTeam: text(),
  notes: text(),
  addedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  addedAt: createdAt(),
}, t => [index('list_entries_list_idx').on(t.listId, t.teamId), index('list_entries_player_idx').on(t.playerId)]);

export const drafts = pgTable('drafts', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  slug: text().notNull(),
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  draftAt: ts(),
  rounds: integer().notNull().default(5),
  orderType: text().notNull().default('straight'), // straight | snake
  pickSeconds: integer(),
  status: text().notNull().default('setup'), // setup | live | paused | complete
  listId: integer().references(() => playerLists.id, { onDelete: 'set null' }),
  public: boolean().notNull().default(true),
  description: text(),
  clockStartedAt: ts(),
  pausedRemaining: integer(),
  createdAt: createdAt(),
}, t => [unique('drafts_slug').on(t.leagueId, t.slug)]);

export const draftOrder = pgTable('draft_order', {
  draftId: integer().notNull().references(() => drafts.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  position: integer().notNull(),
}, t => [primaryKey({ columns: [t.draftId, t.teamId] })]);

export const draftProspects = pgTable('draft_prospects', {
  id: id(),
  draftId: integer().notNull().references(() => drafts.id, { onDelete: 'cascade' }),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  firstName: text().notNull(),
  lastName: text().notNull(),
  position: text(),
  shoots: text(),
  birthdate: date(),
  hometown: text(),
  currentTeam: text(),
  height: text(),
  weight: integer(),
  rank: integer(),
  notes: text(),
}, t => [index('draft_prospects_draft_idx').on(t.draftId)]);

export const draftPicks = pgTable('draft_picks', {
  id: id(),
  draftId: integer().notNull().references(() => drafts.id, { onDelete: 'cascade' }),
  round: integer().notNull(),
  pick: integer().notNull(),
  overall: integer().notNull(),
  teamId: integer().notNull().references(() => teams.id),
  originalTeamId: integer().notNull().references(() => teams.id),
  prospectId: integer().references(() => draftProspects.id, { onDelete: 'set null' }),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  entryId: integer().references(() => listEntries.id, { onDelete: 'set null' }),
  playerName: text(),
  position: text(),
  birthdate: date(),
  hometown: text(),
  currentTeam: text(),
  skipped: boolean().notNull().default(false),
  madeBy: integer().references(() => users.id, { onDelete: 'set null' }),
  madeAt: ts(),
}, t => [unique('draft_picks_overall').on(t.draftId, t.overall), index('draft_picks_team_idx').on(t.teamId)]);

export const trades = pgTable('trades', {
  id: id(),
  leagueId: leagueRef(),
  status: text().notNull().default('pending'), // pending | league | approved | rejected | cancelled
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  proposedByTeamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  notes: text(),
  leagueNote: text(),
  decidedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  decidedAt: ts(),
  /** the day the players moved (an approved trade) */
  effectiveDate: date(),
  /** what approving it changed, so the league can undo it (see src/lib/people/trades.ts) */
  executed: jsonb().$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, t => [index('trades_league_idx').on(t.leagueId, t.status)]);

export const tradeTeams = pgTable('trade_teams', {
  tradeId: integer().notNull().references(() => trades.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  status: text().notNull().default('pending'), // pending | accepted | rejected
  decidedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  decidedAt: ts(),
}, t => [primaryKey({ columns: [t.tradeId, t.teamId] })]);

export const tradeItems = pgTable('trade_items', {
  id: id(),
  tradeId: integer().notNull().references(() => trades.id, { onDelete: 'cascade' }),
  fromTeamId: integer().notNull().references(() => teams.id),
  toTeamId: integer().notNull().references(() => teams.id),
  kind: text().notNull(), // player | pick | list | other
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  pickId: integer().references(() => draftPicks.id, { onDelete: 'set null' }),
  entryId: integer().references(() => listEntries.id, { onDelete: 'set null' }),
  description: text().notNull(),
}, t => [index('trade_items_trade_idx').on(t.tradeId)]);

export const waivers = pgTable('waivers', {
  id: id(),
  leagueId: leagueRef(),
  entryId: integer().references(() => listEntries.id, { onDelete: 'set null' }),
  listId: integer().references(() => playerLists.id, { onDelete: 'set null' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  firstName: text().notNull(),
  lastName: text().notNull(),
  position: text(),
  birthdate: date(),
  hometown: text(),
  reason: text(),
  placedAt: ts().notNull(),
  placedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  clearsAt: ts().notNull(),
  status: text().notNull().default('on'), // on | decide | claimed | cleared | cancelled
  claimId: integer(),
  endedAt: ts(),
  endedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  note: text(),
}, t => [index('waivers_status_idx').on(t.leagueId, t.status, t.clearsAt)]);

export const waiverClaims = pgTable('waiver_claims', {
  id: id(),
  waiverId: integer().notNull().references(() => waivers.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  status: text().notNull().default('pending'), // pending | approved | rejected | withdrawn | closed
  note: text(),
  createdAt: createdAt(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  decidedAt: ts(),
  decidedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  leagueNote: text(),
}, t => [unique('waiver_claims_unique').on(t.waiverId, t.teamId)]);
