// League plans: what a league pays the platform, every year, to run its site, office and scoring
// on Sportnex. The platform owner sets the plans up (Platform console → League plans). A league
// signs up for one itself at /pricing (Stripe checkout, billed to the league), or the console puts
// it on one: free (comp) or paid outside Stripe (manual: e-transfer, cheque or invoice).
import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { PlanFeature } from './types';
import { leagues } from './leagues';
import { users } from './platform';

export const leaguePlans = pgTable('league_plans', {
  id: id(),
  slug: text().notNull(),
  name: text().notNull(),
  tagline: text(),
  /** Markdown, on the pricing page */
  description: text(),
  /** the price of one year, in the currency's smallest unit (cents) */
  amount: integer().notNull(),
  currency: text().notNull().default('cad'),
  /** days free before the first charge (the card is taken at sign-up) */
  trialDays: integer(),
  /** what the plan unlocks (see PlanFeature) */
  features: text().array().$type<PlanFeature[]>().notNull().default(sql`'{}'::text[]`),
  /** the most teams a league on this plan can have; empty: no limit */
  maxTeams: integer(),
  /** selling points on the pricing page, in order */
  highlights: text().array().notNull().default(sql`'{}'::text[]`),
  /** draft: being set up | active: on the pricing page | archived: not sold any more (leagues on it keep it) */
  status: text().notNull().default('draft'),
  /** public: on the pricing page | unlisted: only by its link (a custom plan for one league) */
  visibility: text().notNull().default('public'),
  /** a ribbon on the pricing page: "Most popular" */
  highlight: text(),
  sortOrder: integer().notNull().default(0),
  stripeProductId: text(),
  stripeMode: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [uniqueIndex('league_plans_slug_key').on(t.slug), index('league_plans_status_idx').on(t.status)]);

/**
 * A league's plan and where its payment stands: one row per league. A league with no row was
 * set up before plans existed (or by the console without one) and has everything.
 *
 * status: pending (sign-up checkout not finished) | trialing | active | past_due (a renewal
 * failed; Stripe is retrying) | canceled (ends at currentPeriodEnd) | expired.
 * source: stripe | manual (paid outside Stripe, through currentPeriodEnd) | comp (free) | demo.
 */
export const leagueBilling = pgTable('league_billing', {
  leagueId: integer().primaryKey().references(() => leagues.id, { onDelete: 'cascade' }),
  planId: integer().references(() => leaguePlans.id, { onDelete: 'set null' }),
  status: text().notNull(),
  source: text().notNull(),
  /** what the league pays a year */
  amount: integer().notNull().default(0),
  currency: text().notNull().default('cad'),
  /** paid (or free) through this time; empty: no end */
  currentPeriodEnd: ts(),
  trialEndsAt: ts(),
  cancelAtPeriodEnd: boolean().notNull().default(false),
  canceledAt: ts(),
  /** who gets the invoices and receipts */
  billingEmail: text(),
  billingName: text(),
  stripeCustomerId: text(),
  stripeSubscriptionId: text(),
  stripeCheckoutId: text(),
  stripeMode: text(),
  /** the person who signed the league up */
  signupUserId: integer().references(() => users.id, { onDelete: 'set null' }),
  /** the console's note: why it's free, the invoice number, the deal */
  note: text(),
  /** emails already sent, so each goes once: the renewal they were for */
  renewalNoticeFor: ts(),
  trialNoticeFor: ts(),
  lapseNoticeFor: ts(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('league_billing_subscription_key').on(t.stripeSubscriptionId),
  uniqueIndex('league_billing_checkout_key').on(t.stripeCheckoutId),
  index('league_billing_status_idx').on(t.status),
]);

/** Money a league paid the platform (and refunds): one row per Stripe invoice, refund or manual payment. */
export const leagueInvoices = pgTable('league_invoices', {
  id: id(),
  /** kept when the league is deleted, for the revenue reports */
  leagueId: integer().references(() => leagues.id, { onDelete: 'set null' }),
  leagueName: text().notNull(),
  planId: integer().references(() => leaguePlans.id, { onDelete: 'set null' }),
  kind: text().notNull(), // charge | refund
  /** always positive; a refund takes it away */
  amount: integer().notNull(),
  currency: text().notNull(),
  /** stripe | manual | demo */
  source: text().notNull().default('stripe'),
  stripeRef: text(),
  /** the invoice's number, Stripe's or the one the console typed */
  number: text(),
  description: text(),
  /** Stripe's invoice page and PDF */
  hostedUrl: text(),
  pdfUrl: text(),
  periodStart: ts(),
  periodEnd: ts(),
  occurredAt: ts().notNull().defaultNow(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [
  uniqueIndex('league_invoices_stripe_ref_key').on(t.stripeRef),
  index('league_invoices_league_idx').on(t.leagueId, t.occurredAt),
  index('league_invoices_occurred_idx').on(t.occurredAt),
]);
