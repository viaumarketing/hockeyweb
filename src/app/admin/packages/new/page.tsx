import { PackageForm } from '@/components/commerce/PackageForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { leagueChoices } from '@/lib/commerce/catalog';
import { env } from '@/lib/env';
import { savePackageAction } from '../actions';

export const metadata = { title: 'New package' };

export default async function NewPackage() {
  await requirePlatformAdmin();
  const leagues = await leagueChoices();
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/packages', label: 'Packages' }, { label: 'New' }]}
        title="New package"
        subtitle="Name it, choose what it includes and the leagues it covers. You add its prices next."
      />
      <PackageForm action={savePackageAction.bind(null, null)} leagues={leagues.filter(l => l.status !== 'archived')} cancelHref="/admin/packages" storeHost={`${new URL(env.appUrl).host}/packages/`} />
    </>
  );
}
