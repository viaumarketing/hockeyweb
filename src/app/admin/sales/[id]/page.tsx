import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { ButtonVariant } from '@/components/ui/Button';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { saleDetail } from '@/lib/commerce/console';
import { purchaseState, PURCHASE_KINDS, SOURCE_LABELS } from '@/lib/commerce/labels';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { saleAction, saveNoteAction } from '../actions';

export async function generateMetadata({ params }: PageProps<'/admin/sales/[id]'>) {
  const s = await saleDetail(Number((await params).id));
  return { title: s ? `Sale ${s.p.id}` : 'Sale' };
}

function Op({ id, op, label, variant = 'secondary', confirm, reason, children }: {
  id: number; op: string; label: string; variant?: ButtonVariant; confirm?: string; reason?: string; children?: ReactNode;
}) {
  return (
    <form action={saleAction} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      {children}
      {reason && <Textarea name="reason" rows={2} maxLength={300} placeholder={reason} aria-label={reason} className="min-h-16" />}
      <SubmitButton variant={variant} size="sm" className="w-full" confirm={confirm}>{label}</SubmitButton>
    </form>
  );
}

export default async function SaleAdmin({ params }: PageProps<'/admin/sales/[id]'>) {
  await requirePlatformAdmin();
  const s = await saleDetail(Number((await params).id));
  if (!s) notFound();
  const { p } = s;
  const { timezone } = await getGeneralSettings();
  const st = purchaseState(p, timezone);
  const paid = s.payments.filter(x => x.kind === 'charge').reduce((a, x) => a + x.amount, 0);
  const refunded = s.payments.filter(x => x.kind === 'refund').reduce((a, x) => a + x.amount, 0);
  const dash = `https://dashboard.stripe.com/${p.stripeMode === 'test' ? 'test/' : ''}`;
  const sub = p.kind === 'subscription';
  const running = ['active', 'trialing', 'past_due'].includes(p.status);
  const canRenewal = sub && running && (p.source === 'demo' || (p.source === 'stripe' && !!p.stripeSubscriptionId));
  const canRefund = (p.source === 'stripe' || p.source === 'demo') && paid - refunded > 0 && p.status !== 'refunded' && p.status !== 'pending';
  const canCancel = sub && st.live && p.status !== 'refunded';
  const canEnd = !sub && st.live && p.source !== 'stripe';
  const note = p.note && !/^trial:\d+$/.test(p.note) ? p.note : '';

  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/sales', label: 'Sales & subscribers' }, { label: `Sale ${p.id}` }]}
        eyebrow={<span className="flex flex-wrap items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge><span>{PURCHASE_KINDS[p.kind] ?? p.kind}</span></span>}
        title={p.label}
        subtitle={s.buyer ? <Link href={`/admin/users/${s.buyer.id}`} className="hover:underline">{s.buyer.name ? `${s.buyer.name} · ${p.email}` : p.email}</Link> : p.email}
      />
      {p.status === 'past_due' && <Notice tone="danger" className="mb-6" title="The last renewal failed">Stripe retries the card over the next days; the buyer was asked to update it. Access continues meanwhile.</Notice>}
      {p.status === 'pending' && <Notice tone="warning" className="mb-6" title="Checkout not finished">Nothing was charged. Unfinished checkouts are cleared after two days.</Notice>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Details" />
            <dl className="grid gap-4 p-5 sm:grid-cols-2">
              <Fact label="Through">{SOURCE_LABELS[p.source] ?? p.source}{p.stripeMode ? ` (${p.stripeMode} mode)` : ''}</Fact>
              <Fact label="Bought">{shortDate(p.startsAt, timezone)}</Fact>
              {s.packageName && <Fact label="Package"><Link href={`/admin/packages/${p.packageId}`} className="link">{s.packageName}</Link></Fact>}
              {s.leagueName && <Fact label="League"><Link href={`/admin/leagues/${p.leagueId}`} className="link">{s.leagueName}</Link></Fact>}
              {s.game && <Fact label="Game">{s.game.away} at {s.game.home}, {formatDay(s.game.date, 'medium')}</Fact>}
              <Fact label="Price">{p.amount ? formatMoney(p.amount, p.currency) : 'Free'}{p.promoCode ? ` · code ${p.promoCode}` : ''}</Fact>
              {sub && <Fact label="Period paid to">{p.currentPeriodEnd ? shortDate(p.currentPeriodEnd, timezone) : '—'}</Fact>}
              <Fact label="Access until">{p.accessUntil ? shortDate(p.accessUntil, timezone) : 'No end'}</Fact>
              {sub && <Fact label="Renewal">{p.cancelAtPeriodEnd || p.status === 'canceled' ? 'Stops' : running ? 'Renews automatically' : '—'}</Fact>}
              {s.creator && <Fact label="Given by">{s.creator.name || s.creator.email}</Fact>}
              {p.canceledAt && <Fact label="Cancelled">{shortDate(p.canceledAt, timezone)}</Fact>}
              {st.detail && <Fact label="Where it stands" className="sm:col-span-2">{st.detail}</Fact>}
            </dl>
            {(p.stripeSubscriptionId || p.stripePaymentIntentId || p.stripeCustomerId) && (
              <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-slate-100 px-5 py-3 text-sm">
                {p.stripeSubscriptionId && <a href={`${dash}subscriptions/${p.stripeSubscriptionId}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">Subscription at Stripe <ExternalLink className="size-3.5" aria-hidden /></a>}
                {p.stripePaymentIntentId && <a href={`${dash}payments/${p.stripePaymentIntentId}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">Payment at Stripe <ExternalLink className="size-3.5" aria-hidden /></a>}
                {p.stripeCustomerId && <a href={`${dash}customers/${p.stripeCustomerId}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1">Customer at Stripe <ExternalLink className="size-3.5" aria-hidden /></a>}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Payments" subtitle={s.payments.length ? `${formatMoney(paid, p.currency)} paid${refunded ? `, ${formatMoney(refunded, p.currency)} refunded` : ''}` : undefined} />
            {s.payments.length ? (
              <div className="relative overflow-x-auto">
                <table className="data-table w-full text-sm">
                  <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th><th><span className="sr-only">Receipt</span></th></tr></thead>
                  <tbody>
                    {s.payments.map(x => (
                      <tr key={x.id}>
                        <td className="whitespace-nowrap">{shortDate(x.occurredAt, timezone)}</td>
                        <td>{x.description ?? (x.kind === 'refund' ? 'Refund' : 'Payment')}</td>
                        <td className={`num whitespace-nowrap ${x.kind === 'refund' ? 'text-red-700' : ''}`}>{x.kind === 'refund' ? '−' : ''}{formatMoney(x.amount, x.currency)}</td>
                        <td className="text-right"><Link href={`/account/purchases/receipt/${x.id}`} className="link whitespace-nowrap">Receipt</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="px-5 py-5 text-sm text-slate-500">{p.kind === 'comp' ? 'A gift: no payment.' : 'No payment recorded.'}</p>}
          </Card>

          <Card>
            <CardHeader title="Note" subtitle="Why it was given, refunded or ended. Only the platform team sees it." />
            <form action={saveNoteAction} className="space-y-3 p-5">
              <input type="hidden" name="id" value={p.id} />
              <Textarea name="note" rows={3} maxLength={2000} defaultValue={note} aria-label="Note" />
              <div className="flex justify-end"><SubmitButton variant="secondary" size="sm">Save note</SubmitButton></div>
            </form>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Manage" />
            <div className="space-y-4 p-5 text-sm">
              {canRenewal && (p.cancelAtPeriodEnd
                ? <Op id={p.id} op="resume-renewal" label="Renew again" />
                : <Op id={p.id} op="stop-renewal" label="Stop renewing" confirm="It won't renew; access runs to the end of the period paid for. Continue?" />)}
              {canCancel && (
                <div className="border-t border-slate-100 pt-4">
                  <p className="mb-2 text-slate-600">End it now, without a refund.</p>
                  <Op id={p.id} op="cancel-now" label="Cancel now" variant="danger" reason="Why (kept in the note)" confirm="End access now, without a refund?" />
                </div>
              )}
              {canRefund && (
                <div className="border-t border-slate-100 pt-4">
                  <p className="mb-2 text-slate-600">
                    {sub ? 'Refund the last payment and end the subscription now.' : `Refund ${formatMoney(paid - refunded, p.currency)} and end access now.`}
                    {p.source === 'demo' && ' (Demo: no money moves.)'}
                  </p>
                  <Op id={p.id} op="refund" label="Refund" variant="danger" reason="Why (kept in the note)" confirm="Refund and end access now? This can't be undone." />
                </div>
              )}
              {canEnd && (
                <div className="border-t border-slate-100 pt-4">
                  <p className="mb-2 text-slate-600">{p.kind === 'comp' ? 'End this gift now.' : 'End access now.'}</p>
                  <Op id={p.id} op="end" label="End access now" variant="danger" reason="Why (kept in the note)" confirm="End access now?" />
                </div>
              )}
              {p.status !== 'pending' && p.status !== 'failed' && (
                <div className="border-t border-slate-100 pt-4">
                  <Op id={p.id} op="resend" label={p.kind === 'comp' ? 'Email the gift again' : 'Email the receipt again'} variant="ghost" />
                </div>
              )}
              {!canRenewal && !canCancel && !canRefund && !canEnd && p.status !== 'pending' && <p className="text-slate-500">Nothing to change: it has ended.</p>}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
