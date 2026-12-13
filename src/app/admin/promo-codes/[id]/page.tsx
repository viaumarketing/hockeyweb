import { notFound } from 'next/navigation';
import { Fact } from '@/components/admin/bits';
import { PromoForm } from '@/components/commerce/PromoForm';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages } from '@/lib/commerce/catalog';
import { promoLabel, shortDate } from '@/lib/commerce/pricing';
import { promoById } from '@/lib/commerce/promos';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { stripeMode } from '@/lib/stripe';
import { removePromoAction, savePromoAction } from '../actions';

export async function generateMetadata({ params }: PageProps<'/admin/promo-codes/[id]'>) {
  return { title: (await promoById(Number((await params).id)))?.code ?? 'Promo code' };
}

export default async function EditPromo({ params }: PageProps<'/admin/promo-codes/[id]'>) {
  await requirePlatformAdmin();
  const promo = await promoById(Number((await params).id));
  if (!promo) notFound();
  const [packages, { timezone }, store] = await Promise.all([allPackages(), getGeneralSettings(), getStoreSettings()]);
  const atStripe = promo.stripePromotionCodeId && promo.stripeMode === stripeMode();
  return (
    <>
      <PageHeader crumbs={[{ href: '/admin/promo-codes', label: 'Promo codes' }, { label: promo.code }]} title={<span className="font-mono">{promo.code}</span>} subtitle={promoLabel(promo)} />
      <dl className="mb-6 grid max-w-3xl grid-cols-2 gap-4 rounded-card border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <Fact label="Used">{promo.timesRedeemed}{promo.maxRedemptions != null ? ` of ${promo.maxRedemptions}` : ''} times</Fact>
        <Fact label="Made">{shortDate(promo.createdAt, timezone)}</Fact>
        <Fact label="At Stripe">{atStripe ? promo.stripePromotionCodeId : 'Not yet'}</Fact>
        <Fact label="Changing it">{promo.timesRedeemed ? 'Makes a new discount at Stripe; earlier buyers keep theirs' : 'Nobody has used it yet'}</Fact>
      </dl>
      <PromoForm action={savePromoAction.bind(null, promo.id)} promo={promo} packages={packages.filter(p => p.status !== 'archived' || promo.packageIds.includes(p.id))} tz={timezone} defaultCurrency={store.currency} />
      <Card className="mt-8 max-w-3xl border-red-200">
        <CardHeader title={promo.timesRedeemed ? 'Switch it off for good' : 'Delete this code'} subtitle={promo.timesRedeemed
          ? 'It was used, so it stays in the records: deleting switches it off.'
          : 'Nobody has used it, so it can go.'} />
        <form action={removePromoAction} className="flex justify-end px-5 py-4">
          <input type="hidden" name="id" value={promo.id} />
          <SubmitButton variant="danger" size="sm" confirm={`Delete ${promo.code}?`}>Delete code</SubmitButton>
        </form>
      </Card>
    </>
  );
}
