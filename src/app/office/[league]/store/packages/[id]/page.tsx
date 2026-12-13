import { notFound } from 'next/navigation';
import { ExternalLink } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { PackageForm } from '@/components/commerce/PackageForm';
import { PriceList, STATUS_BADGE } from '@/components/commerce/PackageAdmin';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { packageById } from '@/lib/commerce/catalog';
import { packageStats } from '@/lib/commerce/editor';
import { priceOnSale } from '@/lib/commerce/pricing';
import { revenueByPackage } from '@/lib/commerce/reports';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { getLeagueBySlug } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { removePackageAction, removePriceAction, savePackageAction, savePriceAction, togglePriceAction } from '../../actions';

export const metadata = { title: 'Package' };

export default async function LeaguePackage({ params }: PageProps<'/office/[league]/store/packages/[id]'>) {
  const { league: slug, id } = await params;
  const league = await getLeagueBySlug(slug);
  if (!league) notFound();
  await requireLeagueAdmin(league.id);
  const pkg = await packageById(Number(id));
  if (!pkg || pkg.ownerLeagueId !== league.id) notFound();
  const [stats, { timezone }, store, revenue] = await Promise.all([packageStats([pkg.id]), getGeneralSettings(), getStoreSettings(), revenueByPackage(90, { leagueId: league.id })]);
  const s = stats.get(pkg.id) ?? { active: 0, sold: 0, byPrice: new Map<number, number>() };
  const onSale = pkg.prices.filter(x => priceOnSale(x, timezone));
  const st = STATUS_BADGE[pkg.status] ?? STATUS_BADGE.draft;
  const base = `/office/${league.slug}/store`;
  const inStore = pkg.status === 'active' && onSale.length > 0 && league.status === 'active';
  return (
    <>
      <PageHeader
        crumbs={[{ href: base, label: 'Passes & packages' }, { label: pkg.name }]}
        eyebrow={<Badge tone={st.tone}>{st.label}</Badge>}
        title={pkg.name}
        subtitle={pkg.tagline ?? undefined}
        actions={inStore ? <ButtonLink href={`/packages/${pkg.slug}`} variant="secondary" icon={<ExternalLink className="size-4" />}>See it in the store</ButtonLink> : undefined}
      />
      {pkg.status === 'active' && !onSale.length && <Notice tone="warning" className="mb-6" title="Not in the store yet">Add a price that&apos;s on sale and fans can buy it.</Notice>}
      {pkg.status === 'draft' && <Notice className="mb-6" title="A draft">Nobody can buy it until you set it to On sale.</Notice>}
      <dl className="mb-6 grid grid-cols-3 gap-4 rounded-card border border-slate-200 bg-white p-4">
        <Fact label="Watching with it now">{s.active.toLocaleString('en-CA')}</Fact>
        <Fact label="Bought in all">{s.sold.toLocaleString('en-CA')}</Fact>
        <Fact label="Net, last 90 days">{formatMoney(revenue.find(r => r.packageId === pkg.id)?.net ?? 0, pkg.prices[0]?.currency ?? store.currency)}</Fact>
      </dl>
      <Card className="mb-6">
        <CardHeader title="Prices" subtitle="Each price is a way to buy it. Buyers keep the terms they bought." />
        <PriceList pkg={pkg} used={s.byPrice} tz={timezone} defaultCurrency={store.currency}
          save={priceId => savePriceAction.bind(null, league.slug, pkg.id, priceId)} toggle={togglePriceAction} remove={removePriceAction} hidden={{ league: league.slug }} />
      </Card>
      <h2 className="mb-3 font-display text-xl font-bold uppercase tracking-wide text-slate-900">Package details</h2>
      <PackageForm action={savePackageAction.bind(null, league.slug, pkg.id)} pkg={pkg} ownerName={league.shortName || league.name} cancelHref={base} storeHost={`${new URL(env.appUrl).host}/packages/`} />
      <Card className="mt-8 border-red-200">
        <CardHeader title={s.sold ? 'Retire this package' : 'Delete this package'} subtitle={s.sold
          ? 'Fans bought it, so it can only be archived: it leaves the store and they keep their access.'
          : 'Nobody has bought it, so it can be deleted with its prices.'} />
        <form action={removePackageAction} className="flex justify-end px-5 py-4">
          <input type="hidden" name="league" value={league.slug} />
          <input type="hidden" name="id" value={pkg.id} />
          <SubmitButton variant="danger" size="sm" disabled={s.sold > 0 && pkg.status === 'archived'}
            confirm={s.sold ? `Archive ${pkg.name}? Buyers keep their access.` : `Delete ${pkg.name} and its prices?`}>
            {s.sold ? (pkg.status === 'archived' ? 'Already archived' : 'Archive package') : 'Delete package'}
          </SubmitButton>
        </form>
      </Card>
    </>
  );
}
