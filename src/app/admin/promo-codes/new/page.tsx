import { PromoForm } from '@/components/commerce/PromoForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages } from '@/lib/commerce/catalog';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { savePromoAction } from '../actions';

export const metadata = { title: 'New promo code' };

export default async function NewPromo() {
  await requirePlatformAdmin();
  const [packages, { timezone }, store] = await Promise.all([allPackages(), getGeneralSettings(), getStoreSettings()]);
  return (
    <>
      <PageHeader crumbs={[{ href: '/admin/promo-codes', label: 'Promo codes' }, { label: 'New' }]} title="New promo code" />
      <PromoForm action={savePromoAction.bind(null, null)} packages={packages.filter(p => p.status !== 'archived')} tz={timezone} defaultCurrency={store.currency} />
    </>
  );
}
