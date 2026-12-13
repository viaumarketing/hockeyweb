// Plan & billing: the league's yearly plan with the platform. League admins see where the plan
// stands, pay for it or finish signing up, change plan, stop or resume renewal, open Stripe's
// billing page, read their invoices and set who gets the billing emails. Other staff see the
// plan and who to ask. A league whose plan isn't paid for opens its office here.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CreditCard, ExternalLink, FileText, Receipt, RotateCcw } from 'lucide-react';
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { PlanCard } from '@/components/billing/PlanCard';
import { planDate } from '@/components/office/PlanBanner';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { invoicesOf } from '@/lib/billing/console';
import { onSale, plansForLeague, type PlanRow } from '@/lib/billing/plans';
import { BILLING_SOURCES, featureLabel, isUpgrade, STANDING_LABELS, STANDING_TONE, teamLimitLabel } from '@/lib/billing/rules';
import { leaguePlanState, teamsInUse } from '@/lib/billing/standing';
import { paysByCard } from '@/lib/billing/stripe';
import { getGeneralSettings, platformName } from '@/lib/commerce/settings';
import { formatMoney } from '@/lib/money';
import { office } from '@/lib/office/context';
import { changePlanAction, checkoutAction, contactAction, portalAction, renewalAction } from './actions';

export const metadata = { title: 'Plan & billing' };

const TONE: Record<(typeof STANDING_TONE)[keyof typeof STANDING_TONE], Tone> = { good: 'green', warn: 'amber', bad: 'red', info: 'blue', neutral: 'neutral' };

export default async function BillingPage({ params, searchParams }: PageProps<'/office/[league]/billing'>) {
  const o = await office((await params).league);
  const sp = await searchParams;
  const { league } = o;
  const tz = league.timezone;
  const state = await leaguePlanState(league.id);
  const { billing: b, plan, standing } = state;
  const [general, name, teamCount] = await Promise.all([getGeneralSettings(), platformName(), teamsInUse(league.id)]);
  const help = general.supportEmail;

  if (!o.isAdmin) {
    return (
      <>
        <PageHeader title="Plan & billing" subtitle={`The ${league.name}'s plan with ${name}.`} />
        <Card className="p-5">
          <p className="flex flex-wrap items-center gap-2 text-lg font-bold text-slate-900">
            {plan ? `${plan.name} plan` : 'No plan yet'}
            <Badge tone={TONE[STANDING_TONE[standing.kind]]}>{STANDING_LABELS[standing.kind]}</Badge>
          </p>
          <p className="mt-2 text-sm text-slate-600">
            {standing.officeLocked
              ? "The league's office is closed until its plan is paid for. Only the league's admins can do that, here on this page."
              : "Only the league's admins can change the plan or its billing."}
          </p>
        </Card>
      </>
    );
  }

  const live = paysByCard(b);
  const demo = b?.source === 'demo' && ['trialing', 'active', 'past_due'].includes(b.status);
  const managed = !!b && (b.source === 'manual' || b.source === 'comp') && !['grace', 'lapsed'].includes(standing.kind);
  const ended = ['grace', 'lapsed'].includes(standing.kind) || (!!b && ['canceled', 'expired'].includes(b.status) && standing.kind !== 'ending');
  const invoices = b ? await invoicesOf(league.id, 30) : [];
  const hadTrial = !!b?.trialEndsAt || invoices.some(i => i.kind === 'charge');
  const plans = await plansForLeague(b?.planId ?? null);
  const switchable = live || demo; // the plan changes in place (card on file, or the demo)
  const renewing = live || demo ? !b!.cancelAtPeriodEnd : false;
  const source = BILLING_SOURCES.find(s => s.key === b?.source)?.label;

  return (
    <>
      <PageHeader
        title="Plan & billing"
        subtitle={`The ${league.name}'s yearly plan with ${name}: what it includes, what it costs and when it renews.`}
      />

      {sp.checkout === 'cancelled' && <Notice tone="info" className="mb-6">Checkout cancelled. Nothing was charged.</Notice>}
      {standing.kind === 'setup' && (
        <Notice tone="warning" className="mb-6" title="One step left: the plan's first payment">
          The league&apos;s office opens as soon as the {plan?.name ?? ''} plan is paid for{plan?.trialDays && !hadTrial ? ` (or its ${plan.trialDays}-day free trial starts)` : ''}.
        </Notice>
      )}
      {standing.kind === 'lapsed' && (
        <Notice tone="danger" className="mb-6" title="The league's plan has ended">
          The office is closed and the public site is paused until the plan is renewed. Nothing has been deleted: everything comes back as it was.
        </Notice>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader
            title={<span className="flex flex-wrap items-center gap-2">{plan ? `${plan.name} plan` : 'No plan yet'} <Badge tone={TONE[STANDING_TONE[standing.kind]]}>{STANDING_LABELS[standing.kind]}</Badge></span>}
            subtitle={plan?.tagline ?? (b ? undefined : `The league has every feature while ${name} sets it up.`)}
          />
          <div className="space-y-5 p-5">
            {b ? (
              <dl className="grid gap-4 text-sm sm:grid-cols-2">
                <Row label="Price">{b.source === 'comp' ? 'Free' : `${formatMoney(b.amount, b.currency)} a year`}</Row>
                <Row label="Paid by">{source ?? '—'}</Row>
                <Row label={periodLabel(standing.kind, b, renewing)}>{periodText(standing, b, renewing, tz)}</Row>
                <Row label="Teams">{plan?.maxTeams ? `${teamCount} of ${plan.maxTeams} active teams` : `${teamCount} active ${teamCount === 1 ? 'team' : 'teams'} (no limit)`}</Row>
                {plan && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-semibold uppercase tracking-wider text-slate-500">Included</dt>
                    <dd className="mt-1.5 flex flex-wrap gap-1.5">
                      <Badge tone="green">League site & scoring</Badge>
                      {plan.features.map(f => <Badge key={f} tone="green">{featureLabel(f)}</Badge>)}
                      {plan.features.length === 0 && <span className="text-slate-500">No extras</span>}
                    </dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="text-sm text-slate-600">
                Leagues pay {name} once a year. Choose a plan below to start: the league keeps everything it has, and nothing changes until the first payment goes through.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
              {standing.kind === 'setup' && b?.planId && (
                <form action={checkoutAction.bind(null, league.slug)}>
                  <input type="hidden" name="planId" value={b.planId} />
                  <SubmitButton icon={<CreditCard className="size-4" />} pendingText="Opening checkout…">Continue to payment</SubmitButton>
                </form>
              )}
              {ended && plan && onSale(plan) && (
                <form action={checkoutAction.bind(null, league.slug)}>
                  <input type="hidden" name="planId" value={plan.id} />
                  <SubmitButton variant="accent" icon={<RotateCcw className="size-4" />} pendingText="Opening checkout…">Renew the {plan.name} plan</SubmitButton>
                </form>
              )}
              {(live || demo) && (
                renewing ? (
                  <form action={renewalAction.bind(null, league.slug, false)}>
                    <SubmitButton variant="secondary" confirm={`Stop renewing? The plan runs until ${planDate(b!.currentPeriodEnd, tz) || 'the end of the year paid for'} and nothing more is charged. You can turn renewal back on until then.`} pendingText="Saving…">
                      Stop renewal
                    </SubmitButton>
                  </form>
                ) : (
                  <form action={renewalAction.bind(null, league.slug, true)}>
                    <SubmitButton variant="accent" icon={<RotateCcw className="size-4" />} pendingText="Saving…">Turn renewal back on</SubmitButton>
                  </form>
                )
              )}
              {live && (
                <form action={portalAction.bind(null, league.slug)}>
                  <SubmitButton variant="secondary" icon={<ExternalLink className="size-4" />} pendingText="Opening…">Card & billing details</SubmitButton>
                </form>
              )}
              {managed && (
                <p className="text-sm text-slate-600">
                  {name} manages this league&apos;s plan{b?.note ? ` (${b.note})` : ''}.{' '}
                  {help ? <>To change it, write to <a className="link" href={`mailto:${help}`}>{help}</a>.</> : 'Write to us to change it.'}
                </p>
              )}
              {!b && <p className="text-sm text-slate-500">Choose a plan below.</p>}
            </div>
          </div>
        </Card>

        <Card className="self-start">
          <CardHeader title="Billing contact" subtitle="Receipts and reminders go here and to the league's admins." />
          {b ? (
            <ActionForm action={contactAction.bind(null, league.slug)} className="space-y-4 p-5" aria-label="Billing contact">
              <FormField name="billingName" label="Name or organization">
                <Input id="billingName" name="billingName" maxLength={120} defaultValue={b.billingName ?? ''} />
              </FormField>
              <FormField name="billingEmail" label="Email">
                <Input id="billingEmail" name="billingEmail" type="email" maxLength={254} defaultValue={b.billingEmail ?? ''} />
              </FormField>
              <div className="flex justify-end"><SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton></div>
            </ActionForm>
          ) : (
            <p className="p-5 text-sm text-slate-500">Set once the league has a plan.</p>
          )}
        </Card>
      </div>

      {plans.length > 0 && !managed && (
        <section className="mt-10" aria-labelledby="plans">
          <h2 id="plans" className="font-display text-xl font-extrabold uppercase tracking-tight text-slate-900">
            {switchable ? 'Change plan' : b && !ended && standing.kind !== 'setup' ? 'Plans' : 'Choose a plan'}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {switchable
              ? 'A bigger plan is charged now for the rest of the year. A smaller one leaves a credit for the next renewal.'
              : 'Every plan is billed yearly. You can change plan or stop renewal at any time from this page.'}
          </p>
          <div className="mt-5 grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {plans.map(p => (
              <PlanCard key={p.id} plan={p} current={p.id === b?.planId && !ended && standing.kind !== 'setup'} trial={!hadTrial} featured={!!p.highlight}>
                {planAction(p, { slug: league.slug, current: b?.planId ?? null, switchable, ended, setup: standing.kind === 'setup', from: plan, teamCount })}
              </PlanCard>
            ))}
          </div>
        </section>
      )}

      <Card className="mt-10">
        <CardHeader title="Invoices" subtitle={live ? 'Every invoice is also on Stripe\'s billing page.' : undefined} />
        {invoices.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr><th className="px-5 py-2.5">Date</th><th className="px-5 py-2.5">What</th><th className="px-5 py-2.5 text-right">Amount</th><th className="px-5 py-2.5"><span className="sr-only">Links</span></th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invoices.map(i => (
                  <tr key={i.id}>
                    <td className="whitespace-nowrap px-5 py-3 text-slate-600">{planDate(i.occurredAt, tz)}</td>
                    <td className="px-5 py-3 text-slate-800">
                      {i.description ?? 'League plan'}
                      {i.number && <span className="ml-2 text-xs text-slate-500">#{i.number}</span>}
                      {i.periodEnd && i.kind === 'charge' && <span className="block text-xs text-slate-500">Through {planDate(i.periodEnd, tz)}</span>}
                    </td>
                    <td className={`whitespace-nowrap px-5 py-3 text-right tabular-nums ${i.kind === 'refund' ? 'text-emerald-700' : 'text-slate-900'}`}>
                      {i.kind === 'refund' ? '−' : ''}{formatMoney(i.amount, i.currency)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      {i.hostedUrl && <a href={i.hostedUrl} target="_blank" rel="noopener noreferrer" className="link inline-flex items-center gap-1 text-xs"><Receipt className="size-3.5" aria-hidden /> Invoice</a>}
                      {i.pdfUrl && <a href={i.pdfUrl} target="_blank" rel="noopener noreferrer" className="link ml-3 inline-flex items-center gap-1 text-xs"><FileText className="size-3.5" aria-hidden /> PDF</a>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<Receipt />} title="No invoices yet" className="py-10">Payments for the league&apos;s plan show here.</Empty>
        )}
      </Card>

      <p className="mt-6 text-xs text-slate-500">
        Questions about the plan? {help ? <>Write to <a className="link" href={`mailto:${help}`}>{help}</a>.</> : <>See the <Link className="link" href="/pricing">plans</Link>.</>}
      </p>
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</dt>
      <dd className="mt-1 font-medium text-slate-900">{children}</dd>
    </div>
  );
}

type St = Awaited<ReturnType<typeof leaguePlanState>>['standing'];
type B = NonNullable<Awaited<ReturnType<typeof leaguePlanState>>['billing']>;

function periodLabel(kind: St['kind'], b: B, renewing: boolean): string {
  switch (kind) {
    case 'setup': return 'Starts';
    case 'trial': return 'Free trial';
    case 'ending': return 'Ends';
    case 'grace':
    case 'lapsed': return 'Ended';
    default:
      if (b.source === 'stripe' || b.source === 'demo') return renewing ? 'Renews' : 'Ends';
      return b.source === 'comp' ? 'Free until' : 'Paid through';
  }
}

function periodText(st: St, b: B, renewing: boolean, tz: string): string {
  switch (st.kind) {
    case 'setup': return 'When the first payment goes through';
    case 'trial': return st.endsAt ? `Until ${planDate(st.endsAt, tz)}` : 'Running';
    case 'ending': return planDate(st.endsAt, tz);
    case 'grace': return `${planDate(st.endsAt, tz)} · the office closes on ${planDate(st.graceEndsAt, tz)}`;
    case 'lapsed': return planDate(st.endsAt, tz);
    case 'past_due': return 'Payment failed: Stripe is trying the card again';
    default:
      if (b.source === 'comp' && !b.currentPeriodEnd) return 'No end date';
      return b.currentPeriodEnd ? planDate(b.currentPeriodEnd, tz) + (renewing ? ', by itself' : '') : '—';
  }
}

/** The button under a plan card on the billing page. */
function planAction(p: PlanRow, x: { slug: string; current: number | null; switchable: boolean; ended: boolean; setup: boolean; from: PlanRow | null; teamCount: number }) {
  const tooMany = !!p.maxTeams && x.teamCount > p.maxTeams;
  if (p.id === x.current && !x.ended && !x.setup) return <p className="text-center text-sm font-semibold text-emerald-700">The league&apos;s plan</p>;
  if (tooMany) return <p className="text-center text-sm text-slate-500">{teamLimitLabel(p.maxTeams)}: the league has {x.teamCount} active teams.</p>;
  if (x.switchable) {
    const up = isUpgrade(x.from, p);
    return (
      <form action={changePlanAction.bind(null, x.slug)} className="space-y-2">
        <input type="hidden" name="planId" value={p.id} />
        <SubmitButton variant={up ? 'accent' : 'secondary'} className="w-full" pendingText="Changing…"
          confirm={up ? `Move to the ${p.name} plan? The difference for the rest of the year is charged to the card on file now.` : `Move to the ${p.name} plan? The difference is credited to the next renewal.`}>
          {up ? `Upgrade to ${p.name}` : `Move to ${p.name}`}
        </SubmitButton>
      </form>
    );
  }
  return (
    <form action={checkoutAction.bind(null, x.slug)}>
      <input type="hidden" name="planId" value={p.id} />
      <SubmitButton variant={p.highlight ? 'accent' : 'primary'} className="w-full" pendingText="Opening checkout…">
        {p.id === x.current ? `Pay for ${p.name}` : `Choose ${p.name}`}
      </SubmitButton>
    </form>
  );
}
