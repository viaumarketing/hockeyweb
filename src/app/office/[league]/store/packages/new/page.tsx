import { notFound } from 'next/navigation';
import { PackageForm } from '@/components/commerce/PackageForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { env } from '@/lib/env';
import { getLeagueBySlug } from '@/lib/leagues';
import { savePackageAction } from '../../actions';

export const metadata = { title: 'New package' };

export default async function NewLeaguePackage({ params }: PageProps<'/office/[league]/store/packages/new'>) {
  const league = await getLeagueBySlug((await params).league);
  if (!league) notFound();
  await requireLeagueAdmin(league.id);
  const base = `/office/${league.slug}/store`;
  return (
    <>
      <PageHeader crumbs={[{ href: base, label: 'Passes & packages' }, { label: 'New package' }]} title="New package"
        subtitle={`A package of the ${league.name}'s own: it covers the league's games. You add its prices next.`} />
      <PackageForm action={savePackageAction.bind(null, league.slug, null)} ownerName={league.shortName || league.name} cancelHref={base} storeHost={`${new URL(env.appUrl).host}/packages/`} />
    </>
  );
}
