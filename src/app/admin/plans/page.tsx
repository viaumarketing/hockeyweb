// League plans: what leagues pay the platform each year, and how many leagues are on each.
import Link from 'next/link';
import { ExternalLink, Plus, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { planMetrics } from '@/lib/billing/console';
import { allPlans } from '@/lib/billing/plans';
import { featureLabel, teamLimitLabel } from '@/lib/billing/rules';
import { signupOpen } from '@/lib/billing/signup';
import { unfinishedSignups } from '@/lib/billing/stripe';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatDay, localParts } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'League plans' };

export default async function PlansAdmin() {
  await requirePlatformAdmin();
  const [plans, metrics, pending, { timezone }] = await Promise.all([allPlans(), planMetrics(), unfinishedSignups(), getGeneralSettings()]);
  const open = signupOpen();
  return (
    <>
      <PageHeader
        title="League plans"
        subtitle="What leagues pay the platform, once a year. Plans on sale are on the pricing page; leagues sign up and pay by card, or you put them on a plan from their page."
        actions={<ButtonLink href="/admin/plans/new" icon={<Plus className="size-4" />}>New plan</ButtonLink>}
      />
      {!open && (
        <p className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Sign-ups are closed until Stripe is connected (System page). You can still put leagues on plans from their page.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Yearly, from plans" value={formatMoney(metrics.yearly, metrics.currency, { compact: true })} hint="Plans paid by card or outside Stripe" />
        <Stat label="Paid in, last 30 days" value={formatMoney(metrics.last30, metrics.currency, { compact: true })} hint={`${formatMoney(metrics.last365, metrics.currency, { compact: true })} in the last year`} />
        <Stat label="Leagues on a plan" value={metrics.byStanding.active + metrics.byStanding.trial + metrics.byStanding.ending + metrics.byStanding.past_due}
          hint={`${metrics.byStanding.trial} in a trial · ${metrics.byStanding.none} without a plan`} />
        <Stat label="Need attention" value={metrics.byStanding.past_due + metrics.byStanding.grace + metrics.byStanding.lapsed}
          hint={`${metrics.byStanding.past_due} payment failed · ${metrics.byStanding.grace} ended · ${metrics.byStanding.lapsed} lapsed`} />
      </div>

      <Card className="mt-6">
        <CardHeader title="Plans" action={<Link href="/pricing" className="link inline-flex items-center gap-1 text-sm">Pricing page <ExternalLink className="size-3.5" aria-hidden /></Link>} />
        {plans.length ? (
          <ul className="divide-y divide-slate-100">
            {plans.map(p => (
              <li key={p.id}>
                <Link href={`/admin/plans/${p.id}`} className="flex flex-col gap-2 px-5 py-4 hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                      {p.name}
                      {p.status === 'active' ? <Badge tone="green">On sale</Badge> : p.status === 'draft' ? <Badge>Draft</Badge> : <Badge tone="amber">Archived</Badge>}
                      {p.visibility === 'unlisted' && <Badge tone="blue">By link</Badge>}
                      {p.highlight && <Badge tone="accent">{p.highlight}</Badge>}
                    </span>
                    <span className="mt-0.5 block text-sm text-slate-500">
                      {[teamLimitLabel(p.maxTeams), p.trialDays ? `${p.trialDays} days free` : null, ...p.features.map(featureLabel)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-6 text-sm">
                    <span className="tabular-nums text-slate-600">{p.leagues} {p.leagues === 1 ? 'league' : 'leagues'}</span>
                    <span className="score text-lg text-slate-900">{formatMoney(p.amount, p.currency, { compact: true })}<span className="ml-1 text-xs font-medium text-slate-500">/yr</span></span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-2 px-5 py-10 text-center text-sm text-slate-500">
            <Wallet className="size-6 text-slate-400" aria-hidden />
            No plans yet. Start with two or three: a small plan for rec leagues, and a bigger one with video and the league store.
          </div>
        )}
      </Card>

      {pending.length > 0 && (
        <Card className="mt-6">
          <CardHeader title="Sign-ups not finished" subtitle="Leagues made at sign-up whose first payment never went through. Their office shows only Plan & billing." />
          <ul className="divide-y divide-slate-100 text-sm">
            {pending.map(l => (
              <li key={l.leagueId} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <Link href={`/admin/leagues/${l.leagueId}`} className="font-medium text-slate-900 hover:underline">{l.name}</Link>
                <span className="text-slate-500">{l.email ?? '—'} · {formatDay(localParts(l.createdAt, timezone).date, 'medium')}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
