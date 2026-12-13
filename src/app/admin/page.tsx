import Link from 'next/link';
import { Activity, ArrowRight, Building2, CreditCard, Radio, Repeat, UserPlus, Wallet } from 'lucide-react';
import { Fact, SalesList, StripeModeBadge } from '@/components/admin/bits';
import { StatTile } from '@/components/admin/StatTile';
import { BarList, ColumnChart, Sparkline } from '@/components/commerce/charts';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { planMetrics } from '@/lib/billing/console';
import { salesList } from '@/lib/commerce/console';
import { dashboardNumbers, monthLabel, revenueByMonth, revenueByPackage } from '@/lib/commerce/reports';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { stripeStatus } from '@/lib/commerce/stripe-sync';
import { displayName } from '@/lib/auth/permissions';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Dashboard' };

export default async function AdminDashboard() {
  const viewer = await requirePlatformAdmin();
  const [d, months, byPackage, recent, stripe, { timezone }, plans] = await Promise.all([
    dashboardNumbers(), revenueByMonth(12), revenueByPackage(90), salesList({ page: 1 }), stripeStatus(), getGeneralSettings(), planMetrics(),
  ]);
  const onPlans = plans.byStanding.active + plans.byStanding.trial + plans.byStanding.ending + plans.byStanding.past_due;
  const attention = plans.byStanding.past_due + plans.byStanding.grace + plans.byStanding.lapsed;
  const cur = d.currency;
  const delta = d.revenuePrev30 > 0 ? { pct: ((d.revenue30 - d.revenuePrev30) / d.revenuePrev30) * 100, vs: 'the 30 days before' } : null;
  const hour = Number(new Intl.DateTimeFormat('en-CA', { hour: 'numeric', hour12: false, timeZone: timezone }).format(new Date()));
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <>
      <PageHeader
        eyebrow={<span className="flex items-center gap-2">Platform console <StripeModeBadge s={stripe} /></span>}
        title="Dashboard"
        subtitle={`${hello}, ${displayName(viewer).split(' ')[0]}. Here is how the platform is doing.`}
      />

      {stripe.configured && stripe.keyProblem && <Notice tone="danger" className="mb-6" title="Stripe can't take payments">{stripe.keyProblem} <Link href="/admin/system" className="font-semibold underline">Check the system page</Link></Notice>}
      {stripe.configured && !stripe.keyProblem && !stripe.webhook.source && (
        <Notice tone="warning" className="mb-6" title="Stripe isn't sending its notices here yet">
          Renewals, refunds and cancellations made at Stripe won&apos;t show until it does. <Link href="/admin/system" className="font-semibold underline">Connect Stripe</Link>
        </Notice>
      )}
      {stripe.failedEvents > 0 && (
        <Notice tone="danger" className="mb-6" title={`${stripe.failedEvents} Stripe ${stripe.failedEvents === 1 ? 'notice' : 'notices'} failed`}>
          They are retried automatically. <Link href="/admin/system" className="font-semibold underline">See the details</Link>
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatTile
          label="Monthly recurring revenue"
          value={formatMoney(d.mrr, cur)}
          icon={<Repeat />}
          hint={d.otherMrr.length ? `Plus ${d.otherMrr.map(m => formatMoney(m.amount, m.currency)).join(', ')}` : 'Active subscriptions, spread per month'}
        />
        <StatTile
          label="Revenue, last 30 days"
          value={formatMoney(d.revenue30, cur)}
          icon={<CreditCard />}
          delta={delta}
          trend={<Sparkline values={months.months.map(m => m.net)} label="Net revenue, last 12 months" />}
        />
        <StatTile
          label="Active subscriptions"
          value={d.activeSubscriptions.toLocaleString('en-CA')}
          icon={<Activity />}
          hint={[d.trialing ? `${d.trialing} in a free trial` : null, d.pastDue ? `${d.pastDue} with a failed payment` : null, `${d.passesActive} passes and gifts running`].filter(Boolean).join(' · ')}
        />
        <StatTile label="New accounts, last 30 days" value={d.newAccounts30.toLocaleString('en-CA')} icon={<UserPlus />} hint={`${d.buyers.toLocaleString('en-CA')} people can watch with a package or pass`} />
        <StatTile label="Live games now" value={d.liveGames} icon={<Radio />} hint={d.liveGames ? <Link href="/scores" className="link">See the scores</Link> : 'Nothing on the ice right now'} />
        <StatTile label="Leagues" value={d.leagues.active} icon={<Building2 />} hint={d.leagues.total > d.leagues.active ? `${d.leagues.total - d.leagues.active} more set up or archived` : 'All active'} />
        <StatTile
          label="League plans, a year"
          value={formatMoney(plans.yearly, plans.currency, { compact: true })}
          icon={<Wallet />}
          hint={<Link href="/admin/plans" className="link">{onPlans} {onPlans === 1 ? 'league' : 'leagues'} on a plan{attention ? ` · ${attention} need attention` : ''}{plans.pendingSignups ? ` · ${plans.pendingSignups} sign-ups not finished` : ''}</Link>}
        />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader title="Revenue by month" subtitle={`Net of refunds, in ${cur.toUpperCase()}, by where the money comes from`} action={<Link href="/admin/revenue" className="link text-sm">Revenue share</Link>} />
          <div className="p-5">
            <ColumnChart
              caption="Net revenue by month, by source"
              unit="money"
              currency={cur}
              series={[{ name: 'Platform packages' }, { name: 'League packages' }, { name: 'Game passes' }]}
              columns={months.months.map(m => ({ key: m.month, label: monthLabel(m.month).slice(0, 3), title: monthLabel(m.month, true), values: [m.platform, m.league, m.passes] }))}
            />
          </div>
        </Card>
        <Card>
          <CardHeader title="Top sellers" subtitle="Last 90 days, net" />
          <div className="p-5">
            <BarList
              caption="Net revenue by package, last 90 days"
              unit="money"
              currency={cur}
              rows={byPackage.slice(0, 7).map(p => ({ key: `${p.packageId ?? p.name}`, label: p.name, value: p.net, note: `${p.sales} ${p.sales === 1 ? 'sale' : 'sales'}`, href: p.packageId ? `/admin/packages/${p.packageId}` : undefined }))}
              empty="No sales in the last 90 days."
            />
          </div>
        </Card>
      </div>

      <Card className="mt-6">
        <CardHeader title="Latest sales" action={<Link href="/admin/sales" className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">All sales <ArrowRight className="size-3.5" aria-hidden /></Link>} />
        <SalesList rows={recent.rows.slice(0, 8)} tz={timezone} href={id => `/admin/sales/${id}`} empty="No sales yet. They show here as soon as people buy." />
      </Card>

      <dl className="mt-6 grid gap-4 rounded-card border border-dashed border-slate-300 p-4 text-sm sm:grid-cols-3">
        <Fact label="Store">{stripe.open ? (stripe.demo ? 'Open (demo checkout, no money moves)' : 'Open') : 'Closed: no payments'}</Fact>
        <Fact label="Stripe notices">{stripe.webhook.source ? (stripe.webhook.source === 'environment' ? 'Signing secret from the environment' : 'Connected from the console') : 'Not connected'}</Fact>
        <Fact label="Waiting notices">{stripe.pendingEvents ? `${stripe.pendingEvents} waiting` : 'None'}</Fact>
      </dl>
    </>
  );
}
