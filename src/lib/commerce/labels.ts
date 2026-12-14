// Purchases in words: what kind each is and where it stands, for buyers and for the office.
import type { Tone } from '@/components/ui/Badge';
import { RENEWAL_GRACE_MS, shortDate } from './pricing';

export const PURCHASE_KINDS: Record<string, string> = {
  subscription: 'Subscription',
  one_time: 'One-time pass',
  game_pass: 'Game pass',
  comp: 'Complimentary',
  registration: 'Registration',
};

export const PURCHASE_STATUSES = ['pending', 'active', 'trialing', 'past_due', 'canceled', 'expired', 'refunded', 'failed'] as const;
export const STATUS_LABELS: Record<string, string> = {
  pending: 'Waiting for payment',
  active: 'Active',
  trialing: 'Free trial',
  past_due: 'Payment failed',
  canceled: 'Cancelled',
  expired: 'Ended',
  refunded: 'Refunded',
  failed: 'Not completed',
};
export const SOURCE_LABELS: Record<string, string> = { stripe: 'Stripe', demo: 'Demo checkout', comp: 'Given by the office' };

export interface PurchaseState {
  /** a short status: "Renews Jan 4", "Trial ends Dec 20", "Ended Nov 2" */
  label: string;
  tone: Tone;
  /** the person can watch with it right now */
  live: boolean;
  /** a sentence for the details */
  detail: string | null;
}

type P = {
  kind: string;
  status: string;
  source?: string;
  accessUntil: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  startsAt?: Date | null;
};

/** Where a purchase stands now, in words. */
export function purchaseState(p: P, tz: string, now = Date.now()): PurchaseState {
  const end = p.accessUntil?.getTime() ?? null;
  const periodEnd = p.currentPeriodEnd?.getTime() ?? null;
  const when = (t: number | null) => (t == null ? '' : shortDate(t, tz));
  switch (p.status) {
    case 'pending':
      return { label: 'Waiting for payment', tone: 'amber', live: false, detail: 'It starts as soon as the payment goes through.' };
    case 'failed':
      return { label: 'Not completed', tone: 'neutral', live: false, detail: 'The checkout was not finished. Nothing was charged.' };
    case 'refunded':
      return { label: 'Refunded', tone: 'neutral', live: false, detail: null };
    case 'expired':
      return { label: end ? `Ended ${when(end)}` : 'Ended', tone: 'neutral', live: false, detail: null };
  }
  // a registration fee unlocks nothing to watch
  if (p.kind === 'registration') return { label: 'Paid', tone: 'green', live: false, detail: null };
  if (p.kind === 'subscription') {
    const shown = periodEnd ?? (end != null ? end - RENEWAL_GRACE_MS : null);
    if (p.status === 'canceled') {
      const stop = end ?? periodEnd;
      const live = stop != null && stop > now;
      return live
        ? { label: `Ends ${when(stop)}`, tone: 'amber', live: true, detail: "Cancelled: it won't renew. You can watch until it ends." }
        : { label: stop ? `Ended ${when(stop)}` : 'Cancelled', tone: 'neutral', live: false, detail: null };
    }
    const live = end == null || end > now;
    if (p.status === 'past_due') {
      return { label: 'Payment failed', tone: 'red', live, detail: 'The last renewal could not be charged. Update your card to keep watching.' };
    }
    if (p.status === 'trialing') {
      return {
        label: shown ? `Trial ends ${when(shown)}` : 'Free trial', tone: 'blue', live,
        detail: p.cancelAtPeriodEnd ? "It won't continue after the trial." : 'The first payment is taken when the trial ends, unless you cancel before.',
      };
    }
    if (p.cancelAtPeriodEnd) return { label: shown ? `Ends ${when(shown)}` : 'Ending', tone: 'amber', live, detail: "Set to stop at the end of the period paid for. It won't renew." };
    return { label: shown ? `Renews ${when(shown)}` : 'Active', tone: live ? 'green' : 'neutral', live, detail: null };
  }
  // one-time passes, game passes and comps
  const live = (p.status === 'active' || p.status === 'canceled') && (end == null || end > now) && (!p.startsAt || p.startsAt.getTime() <= now);
  if (!live) return { label: end ? `Ended ${when(end)}` : 'Ended', tone: 'neutral', live: false, detail: null };
  return { label: end ? `Until ${when(end)}` : 'Active', tone: 'green', live: true, detail: null };
}

/** The tone of a status badge in the console's lists. */
export function statusTone(status: string): Tone {
  switch (status) {
    case 'active': return 'green';
    case 'trialing': return 'blue';
    case 'past_due': return 'red';
    case 'pending': return 'amber';
    case 'canceled': return 'amber';
    default: return 'neutral';
  }
}
