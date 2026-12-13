// A league's plan in the console: where it stands, how it pays, and the controls the platform
// keeps for itself (free plans, plans paid outside Stripe, recorded payments, ending a plan).
import { ExternalLink } from 'lucide-react';
import { ActionForm, FormField, FormFieldset } from '@/components/admin/ActionForm';
import { ChoiceCard } from '@/components/commerce/PackageForm';
import { planDate } from '@/components/office/PlanBanner';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { assignPlanAction, endPlanAction, recordPaymentAction, removePlanAction } from '@/app/admin/leagues/plan-actions';
import { invoicesOf } from '@/lib/billing/console';
import { allPlans } from '@/lib/billing/plans';
import { BILLING_SOURCES, STANDING_LABELS, STANDING_TONE } from '@/lib/billing/rules';
import { leaguePlanState } from '@/lib/billing/standing';
import { paysByCard, stripeDashboardUrl } from '@/lib/billing/stripe';
import { CURRENCIES, formatMoney } from '@/lib/money';

const TONE: Record<(typeof STANDING_TONE)[keyof typeof STANDING_TONE], Tone> = { good: 'green', warn: 'amber', bad: 'red', info: 'blue', neutral: 'neutral' };

export async function LeagueBillingCard({ league }: { league: { id: number; name: string; timezone: string } }) {
  const [{ billing: b, plan, standing }, plans, invoices] = await Promise.all([leaguePlanState(league.id), allPlans(), invoicesOf(league.id, 5)]);
  const tz = league.timezone;
  const card = paysByCard(b);
  const stripeUrl = b ? stripeDashboardUrl(b) : null;
  const choices = plans.filter(p => p.status !== 'archived' || p.id === b?.planId);
  return (
    <Card>
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">Plan <Badge tone={TONE[STANDING_TONE[standing.kind]]}>{STANDING_LABELS[standing.kind]}</Badge></span>}
        subtitle={b ? undefined : 'No plan: the league has every feature.'}
        action={stripeUrl ? <a href={stripeUrl} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 text-sm">Stripe <ExternalLink className="size-3.5" aria-hidden /></a> : undefined}
      />
      {b && (
        <dl className="grid grid-cols-2 gap-3 px-5 pt-4 text-sm">
          <div><dt className="text-xs text-slate-500">Plan</dt><dd className="font-medium text-slate-900">{plan?.name ?? 'None (everything)'}</dd></div>
          <div><dt className="text-xs text-slate-500">Paid by</dt><dd className="font-medium text-slate-900">{BILLING_SOURCES.find(s => s.key === b.source)?.label ?? b.source}</dd></div>
          <div><dt className="text-xs text-slate-500">A year</dt><dd className="font-medium tabular-nums text-slate-900">{b.source === 'comp' ? 'Free' : formatMoney(b.amount, b.currency)}</dd></div>
          <div>
            <dt className="text-xs text-slate-500">{standing.kind === 'grace' || standing.kind === 'lapsed' ? 'Ended' : b.cancelAtPeriodEnd ? 'Ends' : b.source === 'stripe' || b.source === 'demo' ? 'Renews' : 'Through'}</dt>
            <dd className="font-medium text-slate-900">{planDate(standing.endsAt ?? b.currentPeriodEnd, tz) || '—'}</dd>
          </div>
          {standing.kind === 'grace' && <div className="col-span-2 text-xs text-red-700">The office closes and the site pauses on {planDate(standing.graceEndsAt, tz)}.</div>}
          {b.note && <div className="col-span-2"><dt className="text-xs text-slate-500">Note</dt><dd className="text-slate-700">{b.note}</dd></div>}
          {(b.billingEmail || b.billingName) && <div className="col-span-2"><dt className="text-xs text-slate-500">Billing contact</dt><dd className="text-slate-700">{[b.billingName, b.billingEmail].filter(Boolean).join(' · ')}</dd></div>}
        </dl>
      )}

      {invoices.length > 0 && (
        <ul className="mx-5 mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          {invoices.map(i => (
            <li key={i.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 truncate text-slate-700">{planDate(i.occurredAt, tz)} · {i.description ?? 'League plan'}</span>
              <span className={`shrink-0 tabular-nums ${i.kind === 'refund' ? 'text-emerald-700' : 'text-slate-900'}`}>{i.kind === 'refund' ? '−' : ''}{formatMoney(i.amount, i.currency)}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-3 p-5">
        {!card && (
          <details className="rounded-lg border border-slate-200 [&_summary::-webkit-details-marker]:hidden">
            <summary className="cursor-pointer list-none px-3 py-2 text-sm font-semibold text-slate-800">{b ? 'Change its plan' : 'Put it on a plan'}</summary>
            <ActionForm action={assignPlanAction.bind(null, league.id)} className="space-y-4 border-t border-slate-100 p-3" aria-label="Put the league on a plan">
              <FormFieldset name="kind" legend="How it pays">
                <div className="space-y-2">
                  <ChoiceCard name="kind" value="manual" defaultChecked={b?.source !== 'comp'} title="Paid outside Stripe" detail="E-transfer, cheque or invoice, through a date" />
                  <ChoiceCard name="kind" value="comp" defaultChecked={b?.source === 'comp'} title="Free" detail="No charge, with or without an end date" />
                  <ChoiceCard name="kind" value="trial" title="Free trial" detail="Until a date; then it pays by card or you record a payment" />
                </div>
              </FormFieldset>
              <FormField name="planId" label="Plan">
                <Select id="planId" name="planId" defaultValue={b?.planId ? String(b.planId) : ''}>
                  <option value="">No plan (every feature: free only)</option>
                  {choices.map(p => <option key={p.id} value={p.id}>{p.name} · {formatMoney(p.amount, p.currency, { compact: true })}/yr{p.status !== 'active' ? ` (${p.status})` : ''}</option>)}
                </Select>
              </FormField>
              <div className="grid grid-cols-2 gap-3">
                <FormField name="until" label="Until" hint="Empty: no end (free only).">
                  <Input id="until" name="until" type="date" />
                </FormField>
                <FormField name="amount" label="A year" hint="Paid outside Stripe.">
                  <Input id="amount" name="amount" inputMode="decimal" placeholder="Plan price" className="tabular-nums" />
                </FormField>
              </div>
              <FormField name="billingEmail" label="Billing email">
                <Input id="billingEmail" name="billingEmail" type="email" defaultValue={b?.billingEmail ?? ''} />
              </FormField>
              <FormField name="note" label="Note" hint="Shown to the league: “Paid by cheque”.">
                <Input id="note" name="note" maxLength={300} defaultValue={b?.note ?? ''} />
              </FormField>
              <div className="flex justify-end"><SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton></div>
            </ActionForm>
          </details>
        )}

        {b?.planId && !card && (
          <details className="rounded-lg border border-slate-200 [&_summary::-webkit-details-marker]:hidden">
            <summary className="cursor-pointer list-none px-3 py-2 text-sm font-semibold text-slate-800">Record a payment</summary>
            <ActionForm action={recordPaymentAction.bind(null, league.id)} className="space-y-4 border-t border-slate-100 p-3" aria-label="Record a payment">
              <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
                <FormField name="amount" label="Amount paid">
                  <Input id="pay-amount" name="amount" required inputMode="decimal" defaultValue={plan ? (plan.amount / 100).toFixed(2) : ''} className="tabular-nums" />
                </FormField>
                <FormField name="currency" label="Currency">
                  <Select id="pay-currency" name="currency" defaultValue={b.currency} className="uppercase">
                    {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
                  </Select>
                </FormField>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <FormField name="paidThrough" label="Pays through">
                  <Input id="paidThrough" name="paidThrough" type="date" required />
                </FormField>
                <FormField name="number" label="Reference" hint="Cheque or invoice number.">
                  <Input id="number" name="number" maxLength={60} />
                </FormField>
              </div>
              <FormField name="note" label="What it was">
                <Input id="pay-note" name="note" maxLength={300} placeholder="E-transfer, 2027 season" />
              </FormField>
              <div className="flex justify-end"><SubmitButton size="sm" pendingText="Recording…">Record payment</SubmitButton></div>
            </ActionForm>
          </details>
        )}

        {b && (
          <div className="flex flex-wrap gap-2 pt-1">
            {!['grace', 'lapsed', 'setup'].includes(standing.kind) && (
              <form action={endPlanAction.bind(null, league.id)}>
                <SubmitButton variant="secondary" size="sm" className="text-red-700"
                  confirm={`End the ${league.name}'s plan now?${card ? ' Its card subscription is cancelled (not refunded).' : ''} Its grace period starts today.`}>
                  End plan now
                </SubmitButton>
              </form>
            )}
            {!card && (
              <form action={removePlanAction.bind(null, league.id)}>
                <SubmitButton variant="ghost" size="sm" confirm={`Take the ${league.name} off plans? It gets every feature, with nothing to pay, until it's put on a plan again.`}>
                  Take off plans
                </SubmitButton>
              </form>
            )}
          </div>
        )}
        {card && <p className="text-xs text-slate-500">It pays by card: changes go through Stripe. Its admins change plan or stop renewal from their office.</p>}
      </div>
    </Card>
  );
}
