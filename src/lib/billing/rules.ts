// League plans: the rules, with no database. What a plan includes, how its price reads, and what
// a league's billing state means for its office and its public site. Kept pure so pages, jobs
// and tests read the same answers.
import type { PlanFeature } from '@/db/schema/types';
import { formatMoney } from '@/lib/money';

export const PLAN_FEATURES: { key: PlanFeature; label: string; detail: string }[] = [
  { key: 'video', label: 'Game video', detail: 'Cameras, live games and replays' },
  { key: 'store', label: 'League store', detail: 'The league sells its own packages and single-game passes' },
  { key: 'domains', label: 'Own web address', detail: "The league's own domain, and team sites" },
  { key: 'ai_recaps', label: 'Recaps by Claude', detail: 'Game recaps written by AI when a game ends' },
];

export const PLAN_FEATURE_KEYS = PLAN_FEATURES.map(f => f.key);

export const featureLabel = (k: PlanFeature) => PLAN_FEATURES.find(f => f.key === k)?.label ?? k;

export type BillingStatus = 'pending' | 'trialing' | 'active' | 'past_due' | 'canceled' | 'expired';
export type BillingSource = 'stripe' | 'manual' | 'comp' | 'demo';

export const BILLING_SOURCES: { key: BillingSource; label: string }[] = [
  { key: 'stripe', label: 'Card (Stripe)' },
  { key: 'manual', label: 'Paid outside Stripe' },
  { key: 'comp', label: 'Free (comp)' },
  { key: 'demo', label: 'Demo' },
];

/** Days a league keeps its office and site after its plan ends, unless the console sets otherwise. */
export const DEFAULT_GRACE_DAYS = 14;
/** A Stripe renewal can arrive a little after the period ends; until then nothing changes. */
const STRIPE_SLACK_MS = 3 * 86_400_000;
const DAY = 86_400_000;

export interface BillingLike {
  status: string;
  source: string;
  planId: number | null;
  currentPeriodEnd: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  updatedAt?: Date | null;
}

/**
 * Where a league stands:
 * - none: no plan (set up before plans, or by the console without one): everything works.
 * - setup: signed up, checkout not finished. The office shows the billing page only.
 * - trial, active: everything works.
 * - past_due: a renewal failed and Stripe is retrying. Everything works; the office is warned.
 * - ending: renewal stopped; everything works until the end date.
 * - grace: the plan ended; everything works until the grace ends, with a warning.
 * - lapsed: ended and the grace is over. The office shows the billing page only and the
 *   public site is paused.
 */
export type StandingKind = 'none' | 'setup' | 'trial' | 'active' | 'past_due' | 'ending' | 'grace' | 'lapsed';

export interface Standing {
  kind: StandingKind;
  /** when the plan ended or ends (ending, grace, lapsed) */
  endsAt: Date | null;
  /** when the office closes and the site pauses (grace) */
  graceEndsAt: Date | null;
  /** the office shows the billing page only */
  officeLocked: boolean;
  /** the public site shows a "paused" page */
  sitePaused: boolean;
}

/** When the plan ended (or will end), or null while it keeps renewing. */
export function planEnd(b: BillingLike, now: number): Date | null {
  const end = b.currentPeriodEnd;
  switch (b.status) {
    case 'canceled':
    case 'expired':
      return end ?? b.canceledAt ?? b.updatedAt ?? new Date(now);
    case 'trialing':
    case 'active':
    case 'past_due':
      if (b.source === 'stripe') {
        // Stripe renews on its own; a period end long gone means a notice was missed
        if (b.cancelAtPeriodEnd && end) return end;
        if (end && end.getTime() + STRIPE_SLACK_MS < now) return end;
        return null;
      }
      if (b.source === 'demo' && !b.cancelAtPeriodEnd) return null; // the demo renews itself
      return end; // manual and comp: paid (or free) through this date; none: no end
    default:
      return null;
  }
}

export function standingOf(b: BillingLike | null, now = Date.now(), graceDays = DEFAULT_GRACE_DAYS): Standing {
  const base = { endsAt: null, graceEndsAt: null, officeLocked: false, sitePaused: false };
  if (!b) return { kind: 'none', ...base };
  if (b.status === 'pending') return { kind: 'setup', ...base, officeLocked: true, sitePaused: true };
  const end = planEnd(b, now);
  if (end && end.getTime() <= now) {
    const graceEndsAt = new Date(end.getTime() + Math.max(0, graceDays) * DAY);
    if (graceEndsAt.getTime() > now) return { kind: 'grace', endsAt: end, graceEndsAt, officeLocked: false, sitePaused: false };
    return { kind: 'lapsed', endsAt: end, graceEndsAt, officeLocked: true, sitePaused: true };
  }
  const stopping = b.cancelAtPeriodEnd || b.status === 'canceled' || b.status === 'expired';
  if (end && stopping) return { kind: 'ending', ...base, endsAt: end };
  if (b.status === 'past_due') return { kind: 'past_due', ...base, endsAt: end };
  if (b.status === 'trialing') return { kind: 'trial', ...base, endsAt: b.trialEndsAt ?? end };
  // end: a manual or comp plan paid (or free) through a date; null: it renews by itself
  return { kind: 'active', ...base, endsAt: end };
}

/** Days until a date (rounded up), for "ends in 12 days". */
export const daysUntil = (at: Date | null, now = Date.now()) => (at ? Math.ceil((at.getTime() - now) / DAY) : null);

export const STANDING_LABELS: Record<StandingKind, string> = {
  none: 'No plan',
  setup: 'Sign-up not finished',
  trial: 'Free trial',
  active: 'Active',
  past_due: 'Payment failed',
  ending: 'Ending',
  grace: 'Ended',
  lapsed: 'Lapsed',
};

export const STANDING_TONE: Record<StandingKind, 'neutral' | 'good' | 'warn' | 'bad' | 'info'> = {
  none: 'neutral',
  setup: 'info',
  trial: 'info',
  active: 'good',
  past_due: 'warn',
  ending: 'warn',
  grace: 'bad',
  lapsed: 'bad',
};

export interface PlanLike {
  id: number;
  features: PlanFeature[];
  maxTeams: number | null;
}

/** What a league may use: everything without a plan, otherwise what its plan includes. */
export function featuresFor(b: Pick<BillingLike, 'planId'> | null, plan: PlanLike | null): { features: Set<PlanFeature>; maxTeams: number | null } {
  if (!b || !plan) return { features: new Set(PLAN_FEATURE_KEYS), maxTeams: null };
  return { features: new Set(plan.features), maxTeams: plan.maxTeams };
}

/** "$1,200 a year" */
export const yearlyPrice = (amount: number, currency: string) => `${formatMoney(amount, currency, { compact: true })} a year`;

/** "About $100 a month, billed yearly" */
export function monthlyHint(amount: number, currency: string): string | null {
  if (amount <= 0) return null;
  return `About ${formatMoney(Math.round(amount / 12), currency, { compact: true })} a month, billed yearly`;
}

export interface PlanDraft {
  name: string;
  slug: string;
  amount: number;
  currency: string;
  trialDays: number | null;
  maxTeams: number | null;
  highlights: string[];
}

export const PLAN_MAX_AMOUNT = 10_000_000; // $100,000 a year
export const PLAN_MIN_AMOUNT = 100; // $1

/** What's wrong with a plan as typed, or null. */
export function planProblem(p: PlanDraft): { field: string; error: string } | null {
  if (!/^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/.test(p.slug)) return { field: 'slug', error: 'Use lowercase letters, digits and dashes (not at the start or end).' };
  if (!Number.isInteger(p.amount) || p.amount < PLAN_MIN_AMOUNT) return { field: 'amount', error: `The yearly price must be at least ${formatMoney(PLAN_MIN_AMOUNT, p.currency)}.` };
  if (p.amount > PLAN_MAX_AMOUNT) return { field: 'amount', error: `The yearly price can be at most ${formatMoney(PLAN_MAX_AMOUNT, p.currency, { compact: true })}.` };
  if (p.trialDays != null && (p.trialDays < 1 || p.trialDays > 90)) return { field: 'trialDays', error: 'A trial is 1 to 90 days (or leave it empty).' };
  if (p.maxTeams != null && (p.maxTeams < 2 || p.maxTeams > 500)) return { field: 'maxTeams', error: 'Allow 2 to 500 teams (or leave it empty for no limit).' };
  if (p.highlights.length > 12) return { field: 'highlights', error: 'At most 12 selling points.' };
  if (p.highlights.some(h => h.length > 120)) return { field: 'highlights', error: 'Keep each selling point under 120 characters.' };
  return null;
}

/** Selling points typed one per line → a clean list. */
export const highlightsFrom = (raw: string | null | undefined) =>
  String(raw ?? '').split(/\r?\n/).map(s => s.replace(/^[-*•\s]+/, '').trim()).filter(Boolean);

/** Whether moving from one plan to another is an upgrade (charged now) or a downgrade (credited). */
export const isUpgrade = (from: { amount: number } | null, to: { amount: number }) => !from || to.amount > from.amount;

/** A team limit, read for people: "Up to 12 teams" / "Any number of teams" */
export const teamLimitLabel = (max: number | null) => (max ? `Up to ${max} teams` : 'Any number of teams');
