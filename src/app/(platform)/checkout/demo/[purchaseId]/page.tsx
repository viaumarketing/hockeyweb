import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Lock } from 'lucide-react';
import { Card, CardBody } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireViewer } from '@/lib/auth/viewer';
import { demoTotal, pendingTrialDays } from '@/lib/commerce/checkout';
import { PURCHASE_KINDS } from '@/lib/commerce/labels';
import { unlocksText, purchaseById } from '@/lib/commerce/purchases';
import { formatMoney } from '@/lib/money';
import { demoPayments } from '@/lib/stripe';
import { leaveDemo, payDemo } from '../../actions';

export const metadata = { title: 'Checkout', robots: { index: false } };

export default async function DemoCheckoutPage({ params }: PageProps<'/checkout/demo/[purchaseId]'>) {
  const id = Number((await params).purchaseId);
  if (!demoPayments()) notFound();
  const viewer = await requireViewer(`/checkout/demo/${id}`);
  const p = Number.isInteger(id) && id > 0 ? await purchaseById(id) : null;
  if (!p || p.userId !== viewer.id || p.source !== 'demo') notFound();
  if (p.status !== 'pending') redirect(`/checkout/success?purchase=${p.id}`);
  const [{ amount, promoLabel }, unlocks] = await Promise.all([demoTotal(p), unlocksText(p)]);
  const trial = pendingTrialDays(p);
  const today = trial ? 0 : amount;

  return (
    <main className="mx-auto max-w-lg px-4 py-10 sm:py-16">
      <p className="eyebrow text-center">Checkout</p>
      <h1 className="mt-1 text-center font-display text-3xl font-extrabold uppercase">Confirm your order</h1>
      <Notice tone="warning" className="mt-6" title="Demo store">
        Payments aren&apos;t set up on this site, so no card is asked for and nothing is charged.
      </Notice>
      <Card className="mt-4">
        <CardBody className="space-y-4 p-6">
          <div>
            <p className="eyebrow">{PURCHASE_KINDS[p.kind] ?? 'Purchase'}</p>
            <p className="mt-1 font-display text-xl font-bold uppercase leading-tight">{p.label}</p>
            <p className="mt-1 text-sm text-slate-600">{unlocks}</p>
          </div>
          <dl className="space-y-2 border-t border-slate-100 pt-4 text-sm">
            <div className="flex justify-between"><dt className="text-slate-600">Price</dt><dd className="tabular-nums">{formatMoney(p.amount, p.currency)}</dd></div>
            {promoLabel && <div className="flex justify-between gap-4"><dt className="text-slate-600">{promoLabel}</dt><dd className="whitespace-nowrap tabular-nums text-emerald-700">−{formatMoney(p.amount - amount, p.currency)}</dd></div>}
            {trial && <div className="flex justify-between"><dt className="text-slate-600">{trial}-day free trial</dt><dd className="text-emerald-700">first payment after the trial</dd></div>}
            <div className="flex justify-between border-t border-slate-100 pt-2 text-base font-semibold"><dt>Due today</dt><dd className="tabular-nums">{formatMoney(today, p.currency)}</dd></div>
          </dl>
          <form action={payDemo}>
            <input type="hidden" name="id" value={p.id} />
            <SubmitButton variant="accent" size="lg" className="w-full" pendingText="Confirming…">
              <Lock className="size-4" aria-hidden /> {today > 0 ? `Pay ${formatMoney(today, p.currency)} (demo)` : 'Start free trial'}
            </SubmitButton>
          </form>
          <form action={leaveDemo} className="text-center">
            <input type="hidden" name="id" value={p.id} />
            <button type="submit" className="text-sm font-medium text-slate-500 hover:text-slate-800 hover:underline">Cancel and go back</button>
          </form>
        </CardBody>
      </Card>
      <p className="mt-4 text-center text-xs text-slate-500">Signed in as {viewer.email}. <Link href="/account/purchases" className="underline">Your purchases</Link></p>
    </main>
  );
}
