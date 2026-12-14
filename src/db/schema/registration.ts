// Online registration: the forms a league opens (a season, a team's tryout or camp) and each
// person's sign-up, paid by card through the platform's checkout when the form has a fee.
import { boolean, date, index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { RegistrationQuestion, RegistrationWaiver, WaiverSignature } from './types';
import { leagues } from './leagues';
import { players, seasons, teams } from './hockey';
import { purchases } from './commerce';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/**
 * A registration form, at /<league>/register/<slug>. kind: season | tryout | camp | other. fee: in
 * cents (0: free). capacity: sign-ups past it go on the waiting list (empty: no limit). intro:
 * Markdown. autoApprove: a sign-up is approved once complete (paid), without the office.
 */
export const registrationForms = pgTable('registration_forms', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().references(() => seasons.id, { onDelete: 'set null' }),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  slug: text().notNull(),
  title: text().notNull(),
  kind: text().notNull().default('season'),
  intro: text(),
  fee: integer().notNull().default(0),
  currency: text().notNull().default('cad'),
  capacity: integer(),
  opensAt: ts(),
  closesAt: ts(),
  questions: jsonb().$type<RegistrationQuestion[]>().notNull().default([]),
  waivers: jsonb().$type<RegistrationWaiver[]>().notNull().default([]),
  autoApprove: boolean().notNull().default(false),
  status: text().notNull().default('draft'), // draft | open | closed
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex('registration_forms_slug_uq').on(t.leagueId, t.slug)]);

/**
 * One person's sign-up. status: pending_payment (sent to checkout) | submitted (for the office) |
 * approved | waitlist | rejected | cancelled. answers: by question id. playerId: the player record
 * made or matched on approval; teamId: the team they were placed on. note: the office's, private.
 */
export const registrations = pgTable('registrations', {
  id: id(),
  leagueId: leagueRef(),
  formId: integer().notNull().references(() => registrationForms.id, { onDelete: 'cascade' }),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  email: text().notNull(),
  firstName: text().notNull(),
  lastName: text().notNull(),
  birthdate: date(),
  position: text(),
  answers: jsonb().$type<Record<string, string | number | boolean | null>>().notNull().default({}),
  waivers: jsonb().$type<WaiverSignature[]>().notNull().default([]),
  status: text().notNull().default('pending_payment'),
  amount: integer().notNull().default(0),
  currency: text().notNull().default('cad'),
  purchaseId: integer().references(() => purchases.id, { onDelete: 'set null' }),
  paidAt: ts(),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  teamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  reviewedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: ts(),
  note: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  index('registrations_form_idx').on(t.formId, t.status),
  index('registrations_league_idx').on(t.leagueId, t.createdAt),
  index('registrations_user_idx').on(t.userId),
  index('registrations_purchase_idx').on(t.purchaseId),
]);
