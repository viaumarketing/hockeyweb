import Link from 'next/link';
import { eq } from 'drizzle-orm';
import { AlertTriangle, CreditCard, ExternalLink, Receipt, Ticket } from 'lucide-react';
import { db } from '@/db';
import { users } from '@/db/schema';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireViewer } from '@/lib/auth/viewer';
import { purchaseGivesAccess } from '@/lib/commerce/access';
import { PURCHASE_KINDS, purchaseState } from '@/lib/commerce/labels';
import { shortDate } from '@/lib/commerce/pricing';
import { purchasesForUser, unlocksText, type PurchaseRow } from '@/lib/commerce/purchases';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatMoney } from '@/lib/money';
import { stripeMode } from '@/lib/stripe';
import { openBilling, toggleRenewal } from './actions';

export const metadata = { title: 'Packages & passes' };

export default async function PurchasesPage() {
  const viewer = await requireViewer('/account/purchases');
  const [{ purchases, payments }, { timezone }, [me]] = await Promise.all([
    purchasesForUser(viewer.id),
    getGeneralSettings(),
    db.select({ cus: users.stripeCustomerId, mode: users.stripeMode }).from(users).where(eq(users.id, viewer.id)).limit(1),
  ]);
  const now = Date.now();
  const current = purchases.filter(p => purchaseGivesAccess(p, now) || (p.status === 'past_due'));
  const waiting = purchases.filter(p => p.status === 'pending' && now - p.createdAt.getTime() < 2 * 86_400_000);
  const past = purchases.filter(p => !current.includes(p) && p.status !== 'pending');
  const unlocks = new Map(await Promise.all(current.map(async p => [p.id, await unlocksText(p)] as const)));
  const billing = !!me?.cus && me.mode === stripeMode() && purchases.some(p => p.source === 'stripe');

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <PageHeader
        title="Packages & passes"
        subtitle="What you have, when it renews or ends, and your receipts."
        actions={
          <>
            {billing && (
              <form action={openBilling}>
                <SubmitButton variant="secondary" pendingText="Opening…"><CreditCard className="size-4" aria-hidden /> Manage billing</SubmitButton>
              </form>
            )}
            <ButtonLink href="/packages" variant="accent">Browse packages</ButtonLink>
          </>
        }
      />

      {!purchases.length ? (
        <Empty icon={<Ticket />} title="Nothing here yet" action={<ButtonLink href="/packages" variant="accent">See the packages</ButtonLink>}>
          Packages unlock live games and replays from the leagues you follow. Anything you buy or are given shows here.
        </Empty>
      ) : (
        <div className="space-y-8">
          <section aria-labelledby="current">
            <h2 id="current" className="mb-3 font-display text-xl font-extrabold uppercase tracking-tight">Active</h2>
            {current.length ? (
              <div className="grid gap-4 md:grid-cols-2">
                {current.map(p => <PurchaseCard key={p.id} p={p} tz={timezone} unlocks={unlocks.get(p.id) ?? ''} billing={billing} />)}
              </div>
            ) : (
              <Empty title="Nothing active right now" action={<ButtonLink href="/packages" size="sm">See the packages</ButtonLink>}>
                Your earlier purchases are listed below.
              </Empty>
            )}
          </section>

          {waiting.length > 0 && (
            <section aria-labelledby="waiting">
              <h2 id="waiting" className="mb-3 font-display text-xl font-extrabold uppercase tracking-tight">Unfinished checkouts</h2>
              <Card>
                <ul className="divide-y divide-slate-100">
                  {waiting.map(p => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900">{p.label}</p>
                        <p className="text-sm text-slate-500">
                          {p.source === 'demo' ? `Started ${shortDate(p.createdAt, timezone)}. Nothing has been charged.` : 'Waiting for the payment to clear. It starts on its own when it does.'}
                        </p>
                      </div>
                      {p.source === 'demo' && <ButtonLink href={`/checkout/demo/${p.id}`} size="sm" variant="secondary">Finish checkout</ButtonLink>}
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          )}

          {past.length > 0 && (
            <section aria-labelledby="past">
              <h2 id="past" className="mb-3 font-display text-xl font-extrabold uppercase tracking-tight">Earlier</h2>
              <Card>
                <ul className="divide-y divide-slate-100">
                  {past.map(p => {
                    const st = purchaseState(p, timezone, now);
                    return (
                      <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-800">{p.label}</p>
                          <p className="text-xs text-slate-500">{PURCHASE_KINDS[p.kind] ?? p.kind} · from {shortDate(p.startsAt, timezone)}</p>
                        </div>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            </section>
          )}

          <section aria-labelledby="payments">
            <Card>
              <CardHeader title={<span id="payments">Payments &amp; receipts</span>} subtitle={billing ? 'Invoices and the card on file are also on the billing page.' : undefined} />
              {payments.length ? (
                <div className="relative overflow-x-auto">
                  <table className="data-table">
                    <thead>
                      <tr><th>Date</th><th>For</th><th className="num">Amount</th><th><span className="sr-only">Receipt</span></th></tr>
                    </thead>
                    <tbody>
                      {payments.map(pay => (
                        <tr key={pay.id}>
                          <td>{shortDate(pay.occurredAt, timezone)}</td>
                          <td className="max-w-[16rem] truncate !whitespace-normal sm:max-w-none">{pay.description || purchases.find(p => p.id === pay.purchaseId)?.label || 'Payment'}</td>
                          <td className={`num font-medium ${pay.kind === 'refund' ? 'text-emerald-700' : ''}`}>
                            {pay.kind === 'refund' ? `−${formatMoney(pay.amount, pay.currency)}` : formatMoney(pay.amount, pay.currency)}
                          </td>
                          <td className="text-right">
                            <Link href={`/account/purchases/receipt/${pay.id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
                              <Receipt className="size-3.5" aria-hidden /> Receipt
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="px-5 py-6 text-sm text-slate-500">No payments yet. Gifts and free trials don&apos;t charge anything.</p>
              )}
            </Card>
          </section>
        </div>
      )}
    </div>
  );
}

function PurchaseCard({ p, tz, unlocks, billing }: { p: PurchaseRow; tz: string; unlocks: string; billing: boolean }) {
  const st = purchaseState(p, tz);
  const renewing = p.kind === 'subscription' && !p.cancelAtPeriodEnd && (p.status === 'active' || p.status === 'trialing');
  const stopping = p.kind === 'subscription' && p.cancelAtPeriodEnd && p.status !== 'canceled' && p.status !== 'past_due';
  return (
    <Card as="article" className="flex flex-col">
      <div className="flex-1 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={st.tone}>{st.label}</Badge>
          <span className="text-xs font-medium text-slate-500">{PURCHASE_KINDS[p.kind] ?? p.kind}</span>
        </div>
        <h3 className="mt-2 font-display text-xl font-bold uppercase leading-tight text-slate-900">{p.label}</h3>
        <p className="mt-1 text-sm text-slate-600">{unlocks}</p>
        {st.detail && <p className="mt-3 text-sm text-slate-700">{st.detail}</p>}
        {p.status === 'past_due' && (
          <Notice tone="danger" className="mt-3" title="Your last payment didn't go through">
            Stripe will try your card again. Update it on the billing page to keep watching.
          </Notice>
        )}
        {p.kind === 'subscription' && renewing && p.currentPeriodEnd && (
          <p className="mt-3 text-sm text-slate-600">
            {p.status === 'trialing' ? 'First payment' : 'Next payment'}: <span className="font-semibold text-slate-900">{formatMoney(p.amount, p.currency)}</span> on {shortDate(p.currentPeriodEnd, tz)}
          </p>
        )}
      </div>
      {(renewing || stopping || (billing && p.source === 'stripe')) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
          {renewing && (
            <form action={toggleRenewal}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="renew" value="0" />
              <SubmitButton variant="ghost" size="sm" pendingText="Cancelling…"
                confirm={`Stop renewing ${p.label}? It keeps working until ${shortDate(p.currentPeriodEnd, tz) || 'the time you paid for ends'}.`}>
                Cancel renewal
              </SubmitButton>
            </form>
          )}
          {stopping && (
            <form action={toggleRenewal}>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="renew" value="1" />
              <SubmitButton variant="primary" size="sm" pendingText="Saving…">Keep renewing</SubmitButton>
            </form>
          )}
          {billing && p.source === 'stripe' && (
            <form action={openBilling} className="ml-auto">
              <SubmitButton variant="ghost" size="sm" pendingText="Opening…">
                {p.status === 'past_due' ? <><AlertTriangle className="size-4 text-red-600" aria-hidden /> Update card</> : <><ExternalLink className="size-4" aria-hidden /> Billing</>}
              </SubmitButton>
            </form>
          )}
        </div>
      )}
    </Card>
  );
}
