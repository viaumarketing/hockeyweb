// Leagues are the tenants of the platform. Every league's data carries its league_id.
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, unique, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, updatedAt } from './_helpers';
import type { LeagueSettings, SocialLinks } from './types';
import { users } from './platform';
import { teams } from './hockey';

export const leagues = pgTable('leagues', {
  id: id(),
  /** the league's address on the platform: /tjhl. Lowercase letters, digits and dashes. */
  slug: text().notNull(),
  name: text().notNull(),
  shortName: text(),
  abbreviation: text().notNull(),
  sport: text().notNull().default('hockey'),
  /** "Junior A", "U18 AAA", "Senior", "Women's"... shown in the directory and on packages */
  level: text(),
  region: text(),
  country: text(),
  timezone: text().notNull().default('America/Toronto'),
  /** active: public | hidden: only staff see it (setting up) | archived: kept, not listed */
  status: text().notNull().default('active'),
  /** shown in the platform's league directory */
  listed: boolean().notNull().default(true),
  logoKey: text(),
  primaryColor: text().notNull().default('#0b2346'),
  secondaryColor: text().notNull().default('#c8102e'),
  tagline: text(),
  about: text(),
  websiteUrl: text(),
  contactEmail: text(),
  contactPhone: text(),
  /** the league's mailing address, as lines */
  mailingAddress: text(),
  social: jsonb().$type<SocialLinks>().notNull().default({}),
  settings: jsonb().$type<LeagueSettings>().notNull().default({}),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex('leagues_slug_key').on(t.slug), index('leagues_status_idx').on(t.status)]);

/**
 * Domains that show a league's site (or one team's page) instead of the platform:
 * "www.tjhl.ca" → the TJHL; "stallionshockey.ca" → the Stallions inside it.
 * Stored lowercase, without "www.".
 */
export const leagueDomains = pgTable('league_domains', {
  domain: text().primaryKey(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  isPrimary: boolean().notNull().default(false),
  createdAt: createdAt(),
}, t => [index('league_domains_league_idx').on(t.leagueId)]);

/**
 * A person's role in a league: admin (the league office), editor (news and media),
 * scorekeeper (scores any game), team (a team manager: their team only).
 */
export const leagueMembers = pgTable('league_members', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  userId: integer().notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text().notNull(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [
  unique('league_members_unique').on(t.leagueId, t.userId, t.role, t.teamId).nullsNotDistinct(),
  index('league_members_user_idx').on(t.userId),
  index('league_members_league_idx').on(t.leagueId, t.role),
]);

export const LEAGUE_ROLES = ['admin', 'editor', 'scorekeeper', 'team'] as const;
export type LeagueRole = (typeof LEAGUE_ROLES)[number];

export const leagueSlugCheck = sql`slug ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'`;
