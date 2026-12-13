import { notFound } from 'next/navigation';
import { PlanForm } from '@/components/billing/PlanForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPlans } from '@/lib/billing/plans';
import { getStoreSettings } from '@/lib/commerce/settings';
import { savePlanAction } from '../actions';

export const metadata = { title: 'Plan' };

export default async function EditPlan({ params }: PageProps<'/admin/plans/[id]'>) {
  await requirePlatformAdmin();
  const id = Number((await params).id);
  const [plans, store] = await Promise.all([allPlans(), getStoreSettings()]);
  const plan = Number.isInteger(id) ? plans.find(p => p.id === id) : undefined;
  if (!plan) notFound();
  return (
    <>
      <PageHeader crumbs={[{ href: '/admin/plans', label: 'League plans' }, { label: plan.name }]} title={plan.name}
        subtitle={`${plan.leagues} ${plan.leagues === 1 ? 'league is' : 'leagues are'} on this plan.`} />
      <PlanForm plan={plan} action={savePlanAction.bind(null, plan.id)} currency={store.currency} leagues={plan.leagues} />
    </>
  );
}
