import { NotInPlan } from '@/components/office/NotInPlan';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { leaguePlanState } from '@/lib/billing/standing';
import { billingLock } from '@/lib/office/context';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Gift, Plus, Search, Ticket, Users, Wallet } from 'lucide-react';
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { SalesList } from '@/components/admin/bits';
import { Pager, StatTile } from '@/components/admin/StatTile';
import { CompForm } from '@/components/commerce/CompForm';
import { coverageText, PackageRows } from '@/components/commerce/PackageAdmin';
import { Badge } from '@/components/ui/Badge';
import { buttonClass, ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Checkbox, Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { allPackages, platformPackagesCovering } from '@/lib/commerce/catalog';
import { PAGE_SIZE, salesList } from '@/lib/commerce/console';
import { packageStats } from '@/lib/commerce/editor';
import { PURCHASE_KINDS, PURCHASE_STATUSES, STATUS_LABELS } from '@/lib/commerce/labels';
import { priceOnSale, priceTag } from '@/lib/commerce/pricing';
import { leagueStoreNumbers } from '@/lib/commerce/reports';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { getLeagueBySlug } from '@/lib/leagues';
import { CURRENCIES, formatMoney } from '@/lib/money';
import { compAction, endCompAction, saveGamePassAction } from './actions';

export const metadata = { title: 'Passes & packages' };

export default async function LeagueStore({ params, searchParams }: PageProps<'/office/[league]/store'>) {
  const [{ league: slug }, sp] = await Promise.all([params, searchParams]);
  const league = await getLeagueBySlug(slug);
  if (!league) notFound();
  const viewer = await requireLeagueAdmin(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const plan = await leaguePlanState(league.id);
  if (!plan.has('store')) {
    return <NotInPlan title="Passes & packages" what="The league store" planName={plan.plan?.name} slug={league.slug}
      detail="Sell your own packages and single-game passes for your games, give passes as gifts, and keep your share of every sale." />;
  }
  const page = Math.max(1, Number(sp.page) || 1);
  // the buyers list's search: an email, what was bought or a promo code; a status; a kind
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const find = {
    q: one(sp.q).trim().slice(0, 100),
    status: (PURCHASE_STATUSES as readonly string[]).includes(one(sp.status)) ? one(sp.status) : '',
    kind: one(sp.kind) in PURCHASE_KINDS ? one(sp.kind) : '',
  };
  const filtered = !!(find.q || find.status || find.kind);
  const pageHref = (n: number) => {
    const u = new URLSearchParams(Object.entries(find).filter(([, v]) => v));
    if (n > 1) u.set('page', String(n));
    return `/office/${league.slug}/store${u.size ? `?${u}` : ''}#buyers`;
  };
  const [own, covering, numbers, buyers, given, { timezone }, store] = await Promise.all([
    allPackages({ ownerLeagueId: league.id }), platformPackagesCovering(league.id), leagueStoreNumbers(league.id),
    salesList({ leagueId: league.id, page, q: find.q || undefined, status: find.status || undefined, kind: find.kind || undefined }, { leagueScope: 'money' }),
    salesList({ leagueId: league.id, kind: 'comp', status: 'active' }, { leagueScope: 'money', limit: 200 }),
    getGeneralSettings(), getStoreSettings(),
  ]);
  const stats = await packageStats(own.map(p => p.id));
  const video = league.rules.video;
  const base = `/office/${league.slug}/store`;
  const delta = numbers.salesPrev30 > 0 ? { pct: ((numbers.sales30 - numbers.salesPrev30) / numbers.salesPrev30) * 100, vs: 'the 30 days before' } : null;
  const now = Date.now();
  const gifts = given.rows.filter(r => !r.accessUntil || r.accessUntil.getTime() > now);
  return (
    <>
      <PageHeader
        title="Passes & packages"
        subtitle={`What fans buy to watch the ${league.name}: your own packages and single-game passes, the platform's packages that include you, and the people with access.`}
        actions={<ButtonLink href={`${base}/packages/new`} icon={<Plus className="size-4" />}>New package</ButtonLink>}
      />
      {video.access !== 'package' && (
        <Notice tone="info" className="mb-6" title={video.access === 'free' ? 'Your games are free to watch' : 'Your games are free with an account'}>
          Packages and passes only sell while watching needs one. Change who can watch in the league&apos;s <Link href={`/office/${league.slug}/settings`} className="font-semibold underline">settings</Link>.
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Your sales, 30 days" value={formatMoney(numbers.sales30, numbers.currency)} icon={<Wallet />} delta={delta} hint={`Before the platform's ${store.platformFeePct}% fee`} />
        <StatTile label="Watching with your passes" value={numbers.activeBuyers.toLocaleString('en-CA')} icon={<Users />} hint="Your packages, game passes and gifts" />
        <StatTile label="Game passes, 30 days" value={numbers.passes30.toLocaleString('en-CA')} icon={<Ticket />} />
        <StatTile label="Gifts running" value={numbers.gifts.toLocaleString('en-CA')} icon={<Gift />} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Your packages" subtitle="Sold by the league: season passes, team bundles. You keep the money, less the platform's fee." />
            <PackageRows packages={own} stats={stats} href={id => `${base}/packages/${id}`} tz={timezone} empty={
              <span>No package of your own yet. <Link href={`${base}/packages/new`} className="link">Make one</Link>: a season pass is a good start.</span>
            } />
          </Card>
          <Card>
            <CardHeader title="Platform packages with your games" subtitle="Their buyers watch your games too; your share of their revenue is in Reports." />
            {covering.length ? (
              <ul className="divide-y divide-slate-100">
                {covering.map(p => {
                  const sale = p.prices.filter(x => priceOnSale(x, timezone));
                  return (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900">{p.status === 'active' && sale.length ? <Link href={`/packages/${p.slug}?league=${league.slug}`} className="hover:underline">{p.name}</Link> : p.name}</p>
                        <p className="text-xs text-slate-500">{coverageText(p)} · {sale.length ? sale.map(x => priceTag(x)).join(', ') : 'not on sale'}</p>
                      </div>
                      {p.status !== 'active' && <Badge>{p.status}</Badge>}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="px-5 py-5 text-sm text-slate-500">No platform package covers the league yet.</p>}
          </Card>
          <Card>
            <span id="buyers" className="block scroll-mt-6" aria-hidden />
            <CardHeader title="Buyers" subtitle="Everyone who bought from the league or got a gift from it, newest first. Open one to refund it or cancel a monthly pass." />
            <form method="get" action={`${base}#buyers`} role="search" className="flex flex-wrap items-end gap-2 border-b border-slate-100 px-5 pb-4">
              <Input name="q" defaultValue={find.q} placeholder="Email, pass or promo code" aria-label="Search buyers" className="min-w-48 flex-1" />
              <Select name="status" defaultValue={find.status} aria-label="Status" className="w-auto">
                <option value="">Any status</option>
                {PURCHASE_STATUSES.filter(x => x !== 'pending').map(x => <option key={x} value={x}>{STATUS_LABELS[x] ?? x}</option>)}
              </Select>
              <Select name="kind" defaultValue={find.kind} aria-label="Kind" className="w-auto">
                <option value="">Any kind</option>
                {Object.entries(PURCHASE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
              <button type="submit" className={buttonClass('secondary', 'md')}><Search className="size-4" aria-hidden /> Find</button>
              {filtered && <Link href={`${base}#buyers`} className="link px-1 py-2 text-sm">Clear</Link>}
            </form>
            <SalesList rows={buyers.rows} tz={timezone} href={id => `${base}/sales/${id}`}
              empty={filtered ? 'No purchase matches.' : 'Nobody has bought from the league yet.'} />
            <Pager page={page} total={buyers.total} size={PAGE_SIZE} href={pageHref} />
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Single-game passes" subtitle="One game, live and its replay." />
            <ActionForm action={saveGamePassAction.bind(null, league.slug)} className="space-y-4 p-5" aria-label="Single-game passes">
              <Checkbox name="enabled" defaultChecked={video.gamePass.enabled} label="Sell single-game passes" hint="Offered on each game's page to people without a package." />
              <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3">
                <FormField name="amount" label="Price">
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">$</span>
                    <Input id="amount" name="amount" inputMode="decimal" defaultValue={(video.gamePass.amount / 100).toFixed(2)} className="pl-7 tabular-nums" />
                  </div>
                </FormField>
                <FormField name="currency" label="Currency">
                  <Select id="currency" name="currency" defaultValue={video.gamePass.currency} className="uppercase">
                    {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
                  </Select>
                </FormField>
              </div>
              <div className="flex justify-end"><SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton></div>
            </ActionForm>
          </Card>
          <Card>
            <CardHeader title="Give access" subtitle="Billets, scouts, media: free access, recorded as a gift." />
            <div className="p-5">
              <CompForm
                compact
                action={compAction.bind(null, league.slug)}
                targets={[
                  { group: 'The league', options: [{ value: `league:${league.id}`, label: `Every ${league.shortName || league.name} game` }] },
                  { group: 'Your packages', options: own.filter(p => p.status !== 'archived').map(p => ({ value: `pkg:${p.id}`, label: p.name })) },
                ]}
              />
            </div>
          </Card>
          {gifts.length > 0 && (
            <Card>
              <CardHeader title="Gifts running" />
              <ul className="divide-y divide-slate-100">
                {gifts.map(g => (
                  <li key={g.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{g.email}</p>
                      <p className="truncate text-xs text-slate-500">{g.label}</p>
                    </div>
                    <form action={endCompAction}>
                      <input type="hidden" name="league" value={league.slug} />
                      <input type="hidden" name="id" value={g.id} />
                      <SubmitButton variant="ghost" size="xs" className="text-red-700 hover:bg-red-50" confirm={`End ${g.email}'s access now?`}>End</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
