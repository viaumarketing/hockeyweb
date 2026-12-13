// The strip above every office page when the league's plan needs someone's attention: a failed
// payment, a plan that stops renewing, a trial about to end, or a plan that has ended (the grace
// period before the office closes and the site pauses). League admins get the link to fix it.
import Link from 'next/link';
import { AlertTriangle, CreditCard, Timer } from 'lucide-react';
import type { LeaguePlanState } from '@/lib/billing/standing';
import { daysUntil } from '@/lib/billing/rules';
import { cx } from '@/lib/cx';
import { formatDay, localParts } from '@/lib/dates';

export const planDate = (at: Date | null | undefined, tz: string) => (at ? formatDay(localParts(at, tz).date, 'medium') : '');

export function PlanBanner({ state, slug, tz, isAdmin, onBilling = false }: {
  state: LeaguePlanState;
  slug: string;
  tz: string;
  isAdmin: boolean;
  onBilling?: boolean;
}) {
  const { standing, plan } = state;
  const name = plan ? `the ${plan.name} plan` : "the league's plan";
  const days = daysUntil(standing.endsAt);
  let tone: 'warn' | 'bad' = 'warn';
  let icon = <AlertTriangle className="size-4 shrink-0" aria-hidden />;
  let text: string | null = null;
  switch (standing.kind) {
    case 'past_due':
      text = isAdmin
        ? `The last payment for ${name} didn't go through. Update the card to keep the league's site and office open.`
        : `The last payment for ${name} didn't go through. A league admin can fix it under Plan & billing.`;
      icon = <CreditCard className="size-4 shrink-0" aria-hidden />;
      break;
    case 'ending':
      if (isAdmin && days !== null && days <= 30) text = `${cap(name)} stops on ${planDate(standing.endsAt, tz)} and won't renew. Turn renewal back on to keep the league running.`;
      break;
    case 'trial':
      if (isAdmin && days !== null && days <= 7) {
        text = state.billing?.source === 'stripe'
          ? `The free trial ends ${days <= 1 ? 'tomorrow' : `in ${days} days`}. The card on file is charged then.`
          : `The free trial ends ${days <= 1 ? 'tomorrow' : `in ${days} days`}. Choose how the league pays to keep it running.`;
        icon = <Timer className="size-4 shrink-0" aria-hidden />;
      }
      break;
    case 'grace':
      tone = 'bad';
      text = `${cap(name)} ended on ${planDate(standing.endsAt, tz)}. On ${planDate(standing.graceEndsAt, tz)} the office closes and the public site is paused${isAdmin ? ' unless the plan is renewed' : ''}.`;
      break;
    default:
  }
  if (!text) return null;
  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={cx('mb-6 flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between',
      tone === 'bad' ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900')}>
      <p className="flex items-start gap-2.5">{icon}<span>{text}</span></p>
      {isAdmin && !onBilling && (
        <Link href={`/office/${slug}/billing`} className={cx('shrink-0 rounded-lg px-3 py-1.5 text-sm font-semibold text-white', tone === 'bad' ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-600 hover:bg-amber-700')}>
          Plan & billing
        </Link>
      )}
    </div>
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
