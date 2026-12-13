// One purchase from the league's store, in its office: what was bought, its payments, and what the
// league can do about it: stop or resume a monthly pass's renewal, cancel it now, refund it, or end
// a gift. Only purchases whose money is the league's (its own packages and its game passes).
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Fact } from '@/components/admin/bits';
import { Badge } from '@/components/ui/Badge';
import type { ButtonVariant } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { saleDetail } from '@/lib/commerce/console';
import { purchaseState, PURCHASE_KINDS } from '@/lib/commerce/labels';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatDay } from '@/lib/dates';
import { getLeagueBySlug } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { endCompAction, saleAction } from '../../actions';

export const metadata = { title: 'Purchase' };

function Op({ slug, id, op, label, variant = 'secondary', confirm, reason, children }: {
  slug: string; id: number; op: string; label: string; variant?: ButtonVariant; confirm?: string; reason?: boolean; children?: ReactNode;
}) {
  return (
    <form action={saleAction} className="space-y-2">
      <input type="hidden" name="league" value={slug} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      {children}
      {reason && <Textarea name="reason" rows={2} maxLength={300} placeholder="Why (the platform team sees it)" aria-label="Why" className="min-h-16" />}
      <SubmitButton variant={variant} size="sm" className="w-full" confirm={confirm}>{label}</SubmitButton>
    </form>
  );
}

export default async function LeagueSale({ params }: PageProps<'/office/[league]/store/sales/[id]'>) {
  const { league: slug, id } = await params;
  const league = await getLeagueBySlug(slug);
  if (!league) notFound();
  await requireLeagueAdmin(league.id);
  const s = await saleDetail(Number(id));
  // the league's money only: its game passes and gifts, and its own packages
  if (!s || (s.p.leagueId !== league.id && s.packageOwner !== league.id)) notFound();
  const { p } = s;
  const base = `/office/${league.slug}/store`;
  const { timezone } = await getGeneralSettings();
  const st = purchaseState(p, timezone);
  const paid = s.payments.filter(x => x.kind === 'charge').reduce((a, x) => a + x.amount, 0);
  const refunded = s.payments.filter(x => x.kind === 'refund').reduce((a, x) => a + x.amount, 0);
  const sub = p.kind === 'subscription';
  const comp = p.kind === 'comp';
  const running = ['active', 'trialing', 'past_due'].includes(p.status);
  const canRenewal = sub && running && (p.source === 'demo' || (p.source === 'stripe' && !!p.stripeSubscriptionId));
  const canRefund = !comp && (p.source === 'stripe' || p.source === 'demo') && paid - refunded > 0 && p.status !== 'refunded' && p.status !== 'pending';
  const canCancel = sub && st.live && p.status !== 'refunded';
  const canEndGift = comp && st.live;

  return (
    <>
      <PageHeader
        crumbs={[{ href: base, label: 'Passes & packages' }, { label: 'Purchase' }]}
        eyebrow={<span className="flex flex-wrap items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge><span>{PURCHASE_KINDS[p.kind] ?? p.kind}</span></span>}
        title={p.label}
        subtitle={s.buyer?.name ? `${s.buyer.name} · ${p.email}` : p.email}
      />
      {p.status === 'past_due' && <Notice tone="danger" className="mb-6" title="The last renewal failed">The card is tried again over the next days, and the buyer was asked to update it. They can still watch meanwhile.</Notice>}
      {p.status === 'pending' && <Notice tone="warning" className="mb-6" title="Checkout not finished">Nothing was charged. Unfinished checkouts are cleared after two days.</Notice>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Details" />
            <dl className="grid gap-4 p-5 sm:grid-cols-2">
              <Fact label="Bought">{shortDate(p.startsAt, timezone)}</Fact>
              {s.packageName && <Fact label="Package">{s.packageName}</Fact>}
              {s.game && <Fact label="Game">{s.game.away} at {s.game.home}, {formatDay(s.game.date, 'medium')}</Fact>}
              <Fact label="Price">{p.amount ? formatMoney(p.amount, p.currency) : 'Free'}{p.promoCode ? ` · code ${p.promoCode}` : ''}</Fact>
              {sub && <Fact label="Paid up to">{p.currentPeriodEnd ? shortDate(p.currentPeriodEnd, timezone) : '—'}</Fact>}
              <Fact label="Can watch until">{p.accessUntil ? shortDate(p.accessUntil, timezone) : 'No end'}</Fact>
              {sub && <Fact label="Renewal">{p.cancelAtPeriodEnd || p.status === 'canceled' ? 'Stops' : running ? 'Renews by itself' : '—'}</Fact>}
              {s.creator && <Fact label="Given by">{s.creator.name || s.creator.email}</Fact>}
              {p.canceledAt && <Fact label="Cancelled">{shortDate(p.canceledAt, timezone)}</Fact>}
              {st.detail && <Fact label="Where it stands" className="sm:col-span-2">{st.detail}</Fact>}
            </dl>
          </Card>

          <Card>
            <CardHeader title="Payments" subtitle={s.payments.length ? `${formatMoney(paid, p.currency)} paid${refunded ? `, ${formatMoney(refunded, p.currency)} refunded` : ''}` : undefined} />
            {s.payments.length ? (
              <div className="relative overflow-x-auto">
                <table className="data-table w-full text-sm">
                  <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th></tr></thead>
                  <tbody>
                    {s.payments.map(x => (
                      <tr key={x.id}>
                        <td className="whitespace-nowrap">{shortDate(x.occurredAt, timezone)}</td>
                        <td>{x.description ?? (x.kind === 'refund' ? 'Refund' : 'Payment')}</td>
                        <td className={`num whitespace-nowrap ${x.kind === 'refund' ? 'text-red-700' : ''}`}>{x.kind === 'refund' ? '−' : ''}{formatMoney(x.amount, x.currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="px-5 py-5 text-sm text-slate-500">{comp ? 'A gift: no payment.' : 'No payment recorded.'}</p>}
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Manage" />
            <div className="space-y-4 p-5 text-sm">
              {canRenewal && (p.cancelAtPeriodEnd
                ? <Op slug={league.slug} id={p.id} op="resume-renewal" label="Renew again" />
                : <Op slug={league.slug} id={p.id} op="stop-renewal" label="Stop renewing" confirm="It won’t renew: they can watch to the end of the period paid for. Continue?" />)}
              {canCancel && (
                <div className="border-t border-slate-100 pt-4">
                  <p className="mb-2 text-slate-600">End the pass now, without a refund.</p>
                  <Op slug={league.slug} id={p.id} op="cancel-now" label="Cancel now" variant="danger" reason confirm="End their access now, without a refund?" />
                </div>
              )}
              {canRefund && (
                <div className="border-t border-slate-100 pt-4">
                  <p className="mb-2 text-slate-600">
                    {sub ? 'Refund the last payment and end the pass now.' : `Refund ${formatMoney(paid - refunded, p.currency)} and end access now.`}
                    {p.source === 'demo' && ' (Demo: no money moves.)'}
                  </p>
                  <Op slug={league.slug} id={p.id} op="refund" label="Refund" variant="danger" reason confirm="Refund and end their access now? This can’t be undone." />
                </div>
              )}
              {canEndGift && (
                <form action={endCompAction} className="space-y-2">
                  <input type="hidden" name="league" value={league.slug} />
                  <input type="hidden" name="id" value={p.id} />
                  <p className="text-slate-600">End this gift now.</p>
                  <SubmitButton variant="danger" size="sm" className="w-full" confirm={`End ${p.email}’s access now?`}>End access now</SubmitButton>
                </form>
              )}
              {!canRenewal && !canCancel && !canRefund && !canEndGift && <p className="text-slate-500">{p.status === 'pending' ? 'Nothing to change yet.' : 'Nothing to change: it has ended.'}</p>}
            </div>
          </Card>
          <p className="px-1 text-xs text-slate-500">Refunds go back to the buyer’s card and come off the league’s sales. A refund or cancellation is recorded with your name.</p>
        </div>
      </div>
    </>
  );
}
