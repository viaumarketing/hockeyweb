import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { PackageForm } from '@/components/commerce/PackageForm';
import { PriceList, STATUS_BADGE, coverageText } from '@/components/commerce/PackageAdmin';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { leagueChoices, packageById } from '@/lib/commerce/catalog';
import { packageStats } from '@/lib/commerce/editor';
import { priceOnSale } from '@/lib/commerce/pricing';
import { revenueByPackage } from '@/lib/commerce/reports';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { formatMoney } from '@/lib/money';
import { removePackageAction, removePriceAction, savePackageAction, savePriceAction, togglePriceAction } from '../actions';

export async function generateMetadata({ params }: PageProps<'/admin/packages/[id]'>) {
  const p = await packageById(Number((await params).id));
  return { title: p?.name ?? 'Package' };
}

export default async function PackageEditor({ params }: PageProps<'/admin/packages/[id]'>) {
  await requirePlatformAdmin();
  const id = Number((await params).id);
  const pkg = await packageById(id);
  if (!pkg) notFound();
  const [leagues, stats, { timezone }, store, revenue] = await Promise.all([
    leagueChoices(), packageStats([pkg.id]), getGeneralSettings(), getStoreSettings(), revenueByPackage(90),
  ]);
  const s = stats.get(pkg.id) ?? { active: 0, sold: 0, byPrice: new Map<number, number>() };
  const net90 = revenue.find(r => r.packageId === pkg.id)?.net ?? 0;
  const onSale = pkg.prices.filter(x => priceOnSale(x, timezone));
  const inStore = pkg.status === 'active' && onSale.length > 0 && (pkg.allLeagues || pkg.leagues.some(l => l.status === 'active'));
  const st = STATUS_BADGE[pkg.status] ?? STATUS_BADGE.draft;
  const currency = pkg.prices[0]?.currency ?? store.currency;

  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/packages', label: 'Packages' }, { label: pkg.name }]}
        eyebrow={<span className="flex flex-wrap items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge>{pkg.ownerLeagueId ? <Badge tone="brand">{pkg.leagues[0]?.name ?? 'League'} package</Badge> : null}</span>}
        title={pkg.name}
        subtitle={pkg.tagline ?? undefined}
        actions={inStore ? <ButtonLink href={`/packages/${pkg.slug}`} variant="secondary" icon={<ExternalLink className="size-4" />}>See it in the store</ButtonLink> : undefined}
      />

      {pkg.status === 'active' && !onSale.length && (
        <Notice tone="warning" className="mb-6" title="Not in the store yet">Add a price that&apos;s on sale and it shows on the packages page.</Notice>
      )}
      {pkg.status === 'active' && onSale.length > 0 && !inStore && (
        <Notice tone="warning" className="mb-6" title="Not in the store yet">None of the leagues it covers is open to the public.</Notice>
      )}
      {pkg.status === 'draft' && <Notice className="mb-6" title="A draft">Nobody can buy it until you set it to On sale.</Notice>}

      <dl className="mb-6 grid grid-cols-2 gap-4 rounded-card border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <Fact label="Watching with it now">{s.active.toLocaleString('en-CA')}</Fact>
        <Fact label="Bought in all">{s.sold.toLocaleString('en-CA')}</Fact>
        <Fact label="Net, last 90 days">{formatMoney(net90, currency)}</Fact>
        <Fact label="Covers">{coverageText(pkg)}</Fact>
      </dl>

      <Card className="mb-6">
        <CardHeader title="Prices" subtitle="Each price is a way to buy the package. Buyers keep the terms they bought." action={
          <Link href={`/admin/sales?packageId=${pkg.id}`} className="link text-sm">Its sales</Link>
        } />
        <PriceList
          pkg={pkg}
          used={s.byPrice}
          tz={timezone}
          defaultCurrency={store.currency}
          save={priceId => savePriceAction.bind(null, pkg.id, priceId)}
          toggle={togglePriceAction}
          remove={removePriceAction}
        />
      </Card>

      <h2 className="mb-3 font-display text-xl font-bold uppercase tracking-wide text-slate-900">Package details</h2>
      <PackageForm
        action={savePackageAction.bind(null, pkg.id)}
        pkg={pkg}
        leagues={pkg.ownerLeagueId ? undefined : leagues}
        ownerName={pkg.ownerLeagueId ? pkg.leagues[0]?.name ?? 'League' : null}
        cancelHref="/admin/packages"
        storeHost={`${new URL(env.appUrl).host}/packages/`}
      />

      <Card className="mt-8 border-red-200">
        <CardHeader title={s.sold ? 'Retire this package' : 'Delete this package'} subtitle={s.sold
          ? 'People bought it, so it can only be archived: it leaves the store and its buyers keep their access.'
          : 'Nobody has bought it, so it can be deleted with its prices.'} />
        <form action={removePackageAction} className="flex justify-end px-5 py-4">
          <input type="hidden" name="id" value={pkg.id} />
          <SubmitButton variant="danger" size="sm" disabled={s.sold > 0 && pkg.status === 'archived'}
            confirm={s.sold ? `Archive ${pkg.name}? It leaves the store; buyers keep their access.` : `Delete ${pkg.name} and its prices? This can't be undone.`}>
            {s.sold ? (pkg.status === 'archived' ? 'Already archived' : 'Archive package') : 'Delete package'}
          </SubmitButton>
        </form>
      </Card>
    </>
  );
}
