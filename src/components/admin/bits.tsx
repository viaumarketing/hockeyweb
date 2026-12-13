// Small pieces the console's pages share.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/Badge';
import { purchaseState, PURCHASE_KINDS } from '@/lib/commerce/labels';
import { shortDate } from '@/lib/commerce/pricing';
import type { StripeStatus } from '@/lib/commerce/stripe-sync';
import { cx } from '@/lib/cx';
import { formatMoney } from '@/lib/money';

export const LEAGUE_STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'neutral'; detail: string }> = {
  active: { label: 'Public', tone: 'green', detail: 'Its site is open to everyone' },
  hidden: { label: 'Setting up', tone: 'amber', detail: 'Only its staff see the site while it gets ready' },
  archived: { label: 'Archived', tone: 'neutral', detail: 'Kept for the records; hidden from the public' },
};

export function StripeModeBadge({ s }: { s: Pick<StripeStatus, 'mode' | 'demo' | 'configured' | 'keyProblem'> }) {
  if (s.configured && s.keyProblem) return <Badge tone="red">Stripe key problem</Badge>;
  if (s.mode === 'live') return <Badge tone="green">Stripe · live</Badge>;
  if (s.mode === 'test') return <Badge tone="amber">Stripe · test mode</Badge>;
  if (s.demo) return <Badge tone="purple">Demo payments</Badge>;
  return <Badge tone="neutral">Payments off</Badge>;
}

type SaleLike = {
  id: number;
  label: string;
  email: string;
  kind: string;
  status: string;
  source?: string;
  amount: number;
  currency: string;
  startsAt: Date;
  accessUntil: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  paid?: number;
  refunded?: number;
};

/** Purchases as a list that reads well on a phone and lines up on a desktop. */
export function SalesList({ rows, tz, href, empty = 'No sales match.' }: { rows: SaleLike[]; tz: string; href?: (id: number) => string; empty?: ReactNode }) {
  if (!rows.length) return <p className="px-5 py-8 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map(r => {
        const st = purchaseState(r, tz);
        const inner = (
          <>
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-slate-900">{r.label}</p>
              <p className="truncate text-xs text-slate-500">{r.email} · {PURCHASE_KINDS[r.kind] ?? r.kind} · {shortDate(r.startsAt, tz)}</p>
              <span className="mt-1 block sm:hidden"><Badge tone={st.tone}>{st.label}</Badge></span>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1 self-start sm:self-center">
              <span className="text-sm font-semibold tabular-nums text-slate-900">
                {r.paid != null ? formatMoney(r.paid - (r.refunded ?? 0), r.currency) : formatMoney(r.amount, r.currency)}
              </span>
              <span className="hidden sm:block"><Badge tone={st.tone}>{st.label}</Badge></span>
            </div>
          </>
        );
        return (
          <li key={r.id}>
            {href
              ? <Link href={href(r.id)} className="flex items-center gap-3 px-5 py-3 hover:bg-slate-50">{inner}</Link>
              : <div className="flex items-center gap-3 px-5 py-3">{inner}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/** A labelled fact in a details card. */
export function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cx('min-w-0', className)}>
      <dt className="text-xs font-medium text-slate-500">{label}</dt>
      <dd className="mt-0.5 break-words text-sm text-slate-900">{children}</dd>
    </div>
  );
}
