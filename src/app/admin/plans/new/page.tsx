import { PlanForm } from '@/components/billing/PlanForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { getStoreSettings } from '@/lib/commerce/settings';
import { savePlanAction } from '../actions';

export const metadata = { title: 'New plan' };

export default async function NewPlan() {
  await requirePlatformAdmin();
  const store = await getStoreSettings();
  return (
    <>
      <PageHeader crumbs={[{ href: '/admin/plans', label: 'League plans' }, { label: 'New' }]} title="New plan" subtitle="A yearly plan leagues can sign up for." />
      <PlanForm plan={null} action={savePlanAction.bind(null, null)} currency={store.currency} />
    </>
  );
}
