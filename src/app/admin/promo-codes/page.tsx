import Link from 'next/link';
import { ChevronRight, Plus, RefreshCw, Tag } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages } from '@/lib/commerce/catalog';
import { promoLabel, shortDate } from '@/lib/commerce/pricing';
import { listPromos } from '@/lib/commerce/promos';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { keyProblem } from '@/lib/commerce/stripe-sync';
import { stripe, stripeMode } from '@/lib/stripe';
import { syncPromosAction } from './actions';

export const metadata = { title: 'Promo codes' };

export default async function PromoCodes() {
  await requirePlatformAdmin();
  const [codes, packages, { timezone }] = await Promise.all([listPromos(), allPackages(), getGeneralSettings()]);
  const names = new Map(packages.map(p => [p.id, p.name]));
  const atStripe = !!stripe() && !keyProblem();
  const mode = stripeMode();
  const now = Date.now();
  const missing = atStripe ? codes.filter(c => c.active && !(c.stripePromotionCodeId && c.stripeMode === mode)).length : 0;
  return (
    <>
      <PageHeader
        title="Promo codes"
        subtitle={atStripe ? 'Discounts buyers type at checkout. Each one is kept in step with Stripe.' : 'Discounts buyers type at checkout.'}
        actions={<>
          {atStripe && (
            <form action={syncPromosAction}>
              <SubmitButton variant="secondary" icon={<RefreshCw className="size-4" />} pendingText="Sending…">Send to Stripe</SubmitButton>
            </form>
          )}
          <ButtonLink href="/admin/promo-codes/new" icon={<Plus className="size-4" />}>New code</ButtonLink>
        </>}
      />
      {missing > 0 && <p className="mb-4 text-sm text-amber-800">{missing} active {missing === 1 ? 'code is' : 'codes are'} not at Stripe yet: they are sent when first used, or now with “Send to Stripe”.</p>}
      {!codes.length ? (
        <Empty icon={<Tag />} title="No promo codes yet" action={<ButtonLink href="/admin/promo-codes/new">Make the first code</ButtonLink>}>
          A code takes a percentage or an amount off, for a first payment, some months or every payment.
        </Empty>
      ) : (
        <Card>
          <ul className="divide-y divide-slate-100">
            {codes.map(c => {
              const expired = !!c.expiresAt && c.expiresAt.getTime() <= now;
              const usedUp = c.maxRedemptions != null && c.timesRedeemed >= c.maxRedemptions;
              const state = !c.active ? <Badge>Off</Badge> : expired ? <Badge tone="amber">Expired</Badge> : usedUp ? <Badge tone="amber">Used up</Badge> : <Badge tone="green">Active</Badge>;
              const where = c.packageIds.length ? c.packageIds.map(id => names.get(id) ?? 'a removed package').join(', ') : 'Every package';
              return (
                <li key={c.id}>
                  <Link href={`/admin/promo-codes/${c.id}`} className="group flex items-center gap-4 px-5 py-4 hover:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold tracking-wide text-slate-900 group-hover:underline">{c.code}</span>
                        {state}
                        {atStripe && c.active && (c.stripePromotionCodeId && c.stripeMode === mode ? <Badge tone="blue">At Stripe</Badge> : <Badge tone="amber">Not at Stripe yet</Badge>)}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-600">{promoLabel(c)} · {where}</p>
                      {c.description && <p className="mt-0.5 truncate text-xs text-slate-500">{c.description}</p>}
                    </div>
                    <div className="hidden shrink-0 text-right sm:block">
                      <p className="text-sm font-semibold tabular-nums text-slate-900">{c.timesRedeemed}{c.maxRedemptions != null ? ` of ${c.maxRedemptions}` : ''}</p>
                      <p className="text-xs text-slate-500">{c.expiresAt ? `${expired ? 'ended' : 'until'} ${shortDate(new Date(c.expiresAt.getTime() - 1), timezone)}` : 'used · no end'}</p>
                    </div>
                    <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
