// Platform-wide tables: people and their sign-in, keys the platform keeps, the audit log,
// email, alerts and follows. A person has one account across every league.
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { AlertPrefs } from './types';
import { leagues } from './leagues';
import { teams } from './hockey';

/** Everyone: fans, league staff and the platform's own team. Emails are stored lowercase. */
export const users = pgTable('users', {
  id: id(),
  email: text().notNull(),
  name: text(),
  /** scrypt hash; empty for accounts that only sign in with emailed links */
  passwordHash: text(),
  emailVerifiedAt: ts(),
  /** 'owner' | 'admin': runs the platform (every league, packages, payments). Empty for everyone else. */
  platformRole: text(),
  avatarKey: text(),
  /** the person at Stripe, per mode: "test" or "live" */
  stripeCustomerId: text(),
  stripeMode: text(),
  // two-step sign-in (RFC 6238 codes)
  totpSecret: text(),
  totpEnabledAt: ts(),
  totpLastStep: bigint({ mode: 'number' }),
  totpBackupCodes: jsonb().$type<string[]>(),
  totpPending: text(),
  alertPrefs: jsonb().$type<AlertPrefs>(),
  timezone: text(),
  /** the language of the emails the person gets: en | fr; empty: each league's own */
  locale: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  lastLoginAt: ts(),
  disabledAt: ts(),
}, t => [
  uniqueIndex('users_email_key').on(t.email),
  index('users_platform_role_idx').on(t.platformRole).where(sql`platform_role is not null`),
]);

/** Signed-in browsers. Only a hash of each session token is stored. */
export const sessions = pgTable('sessions', {
  id: text().primaryKey(),
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
  expiresAt: ts().notNull(),
  lastSeenAt: ts(),
  ip: text(),
  userAgent: text(),
  /** password accepted, two-step code still to come */
  twoStepPending: boolean().notNull().default(false),
  /** a platform admin viewing the site as this person */
  impersonatorId: integer().references(() => users.id, { onDelete: 'cascade' }),
}, t => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)]);

/** Links sent by email (confirm, reset, sign in, invitation). Only hashes are stored; each works once. */
export const userTokens = pgTable('user_tokens', {
  tokenHash: text().primaryKey(),
  userId: integer().references(() => users.id, { onDelete: 'cascade' }),
  kind: text().notNull(), // verify | reset | magic | invite
  email: text().notNull(),
  data: jsonb().$type<Record<string, unknown>>(),
  expiresAt: ts().notNull(),
  usedAt: ts(),
  createdAt: createdAt(),
}, t => [index('user_tokens_user_idx').on(t.userId, t.kind), index('user_tokens_email_idx').on(t.email, t.kind)]);

/** Counters for rate limits that hold across every app instance. */
export const rateLimits = pgTable('rate_limits', {
  key: text().notNull(),
  windowStart: ts().notNull(),
  count: integer().notNull().default(0),
}, t => [primaryKey({ columns: [t.key, t.windowStart] }), index('rate_limits_window_idx').on(t.windowStart)]);

/** Platform settings (name, branding, currency, fees...). */
export const platformSettings = pgTable('platform_settings', {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: updatedAt(),
});

/** Keys the platform keeps for itself (alert signing keys, video signing keys). Never shown. */
export const secrets = pgTable('secrets', {
  key: text().primaryKey(),
  value: text().notNull(),
  updatedAt: updatedAt(),
});

/**
 * The change history: who changed what and when. Written by database triggers (see the
 * audit migration) for every change made inside `withActor()`, so nothing is forgotten.
 */
export const auditLog = pgTable('audit_log', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  at: createdAt(),
  /** the transaction: one save's changes share it */
  txId: bigint({ mode: 'number' }),
  userId: integer(),
  actorName: text(),
  actorRole: text(),
  via: text(),
  ip: text(),
  leagueId: integer(),
  tableName: text().notNull(),
  rowId: text(),
  op: text().notNull(), // insert | update | delete
  gameId: integer(),
  playerId: integer(),
  teamId: integer(),
  seasonId: integer(),
  oldData: jsonb(),
  newData: jsonb(),
}, t => [
  index('audit_league_at_idx').on(t.leagueId, t.at),
  index('audit_tx_idx').on(t.txId),
  index('audit_game_idx').on(t.gameId).where(sql`game_id is not null`),
  index('audit_player_idx').on(t.playerId).where(sql`player_id is not null`),
  index('audit_user_idx').on(t.userId),
  index('audit_row_idx').on(t.tableName, t.rowId),
]);

/** Keys for the private parts of the API. Only a hash is kept; the key is shown once. */
export const apiKeys = pgTable('api_keys', {
  id: id(),
  leagueId: integer().references(() => leagues.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  prefix: text().notNull(),
  keyHash: text().notNull(),
  scopes: text().array().notNull().default(sql`'{}'::text[]`),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  lastUsedAt: ts(),
  revokedAt: ts(),
}, t => [uniqueIndex('api_keys_hash_key').on(t.keyHash), index('api_keys_league_idx').on(t.leagueId)]);

/** Emails sent. Without a mail service they wait here (the outbox) with their text. */
export const emailLog = pgTable('email_log', {
  id: id(),
  leagueId: integer().references(() => leagues.id, { onDelete: 'set null' }),
  toAddr: text().notNull(),
  subject: text().notNull(),
  kind: text(),
  status: text().notNull(), // sending | sent | failed | outbox
  error: text(),
  bodyText: text(),
  bodyHtml: text(),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('email_log_at_idx').on(t.createdAt), index('email_log_league_idx').on(t.leagueId, t.createdAt)]);

/** Browsers that turned alerts on (web push). */
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: id(),
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text().notNull(),
  p256dh: text().notNull(),
  auth: text().notNull(),
  device: text(),
  createdAt: createdAt(),
  lastOkAt: ts(),
  fails: integer().notNull().default(0),
  lastError: text(),
}, t => [uniqueIndex('push_endpoint_key').on(t.endpoint), index('push_user_idx').on(t.userId)]);

/** Alerts sent (a goal, a final...): one row each so none goes out twice. */
export const alertsSent = pgTable('alerts_sent', {
  key: text().primaryKey(),
  leagueId: integer().references(() => leagues.id, { onDelete: 'cascade' }),
  kind: text().notNull(),
  title: text(),
  gameId: integer(),
  devices: integer().notNull().default(0),
  delivered: integer().notNull().default(0),
  failed: integer().notNull().default(0),
  emails: integer().notNull().default(0),
  createdAt: createdAt(),
}, t => [index('alerts_sent_at_idx').on(t.createdAt)]);

/** Teams a person follows, in any league. */
export const teamFollows = pgTable('team_follows', {
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, t => [primaryKey({ columns: [t.userId, t.teamId] }), index('team_follows_team_idx').on(t.teamId)]);

/** Leagues a person follows. */
export const leagueFollows = pgTable('league_follows', {
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, t => [primaryKey({ columns: [t.userId, t.leagueId] }), index('league_follows_league_idx').on(t.leagueId)]);
