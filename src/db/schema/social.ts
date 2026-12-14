// Automatic social media posts: the accounts a league (or a team) connected, and each post made.
import { index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { SocialPostKinds } from './types';
import { leagues } from './leagues';
import { teams } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/**
 * A connected account. network: facebook (a Page) | instagram (a professional account, through its
 * Facebook Page) | x | webhook (a URL that gets each post as JSON, for Zapier, Make or the league's
 * own tools; externalId holds the URL). token and refreshToken are sealed (src/lib/crypto).
 * posts: what it posts by itself. status: active | error (lastError says why) | off.
 */
export const socialAccounts = pgTable('social_accounts', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  network: text().notNull(),
  externalId: text().notNull(),
  name: text().notNull(),
  token: text(),
  refreshToken: text(),
  expiresAt: ts(),
  posts: jsonb().$type<SocialPostKinds>().notNull().default({}),
  status: text().notNull().default('active'),
  lastError: text(),
  connectedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('social_accounts_uq').on(t.leagueId, t.network, t.externalId),
  index('social_accounts_league_idx').on(t.leagueId),
]);

/**
 * A post, made once per account and thing: kind final | recap | news | stars | manual, ref names it
 * (game:123, news:45, stars:week:2026-12-07). status: queued | sent | failed | skipped.
 */
export const socialPosts = pgTable('social_posts', {
  id: id(),
  leagueId: leagueRef(),
  accountId: integer().notNull().references(() => socialAccounts.id, { onDelete: 'cascade' }),
  kind: text().notNull(),
  ref: text().notNull(),
  text: text().notNull(),
  imageUrl: text(),
  link: text(),
  status: text().notNull().default('queued'),
  externalId: text(),
  error: text(),
  attempts: integer().notNull().default(0),
  postedAt: ts(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('social_posts_uq').on(t.accountId, t.kind, t.ref),
  index('social_posts_league_idx').on(t.leagueId, t.createdAt),
  index('social_posts_queue_idx').on(t.status, t.createdAt),
]);
