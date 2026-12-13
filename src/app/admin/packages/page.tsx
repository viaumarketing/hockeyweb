import { Package, Plus } from 'lucide-react';
import { PackageRows } from '@/components/commerce/PackageAdmin';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages } from '@/lib/commerce/catalog';
import { packageStats } from '@/lib/commerce/editor';
import { getGeneralSettings } from '@/lib/commerce/settings';

export const metadata = { title: 'Packages' };

export default async function PackagesAdmin() {
  await requirePlatformAdmin();
  const [list, { timezone }] = await Promise.all([allPackages(), getGeneralSettings()]);
  const stats = await packageStats(list.map(p => p.id));
  const platform = list.filter(p => p.ownerLeagueId == null);
  const byLeague = new Map<string, typeof list>();
  for (const p of list.filter(x => x.ownerLeagueId != null)) {
    const name = p.leagues[0]?.name ?? 'League';
    byLeague.set(name, [...(byLeague.get(name) ?? []), p]);
  }
  const href = (id: number) => `/admin/packages/${id}`;
  return (
    <>
      <PageHeader
        title="Packages"
        subtitle="What the store sells. A package covers one or more leagues; each of its prices is a way to buy it."
        actions={<ButtonLink href="/admin/packages/new" icon={<Plus className="size-4" />}>New package</ButtonLink>}
      />
      <Card>
        <CardHeader title="Platform packages" subtitle="Sold by the platform; revenue is shared with the leagues by watch time." />
        <PackageRows packages={platform} stats={stats} href={href} tz={timezone} empty={
          <span className="flex flex-col items-center gap-2"><Package className="size-6 text-slate-400" aria-hidden />No platform packages yet. Start with an all-access pass covering every league.</span>
        } />
      </Card>
      <Card className="mt-6">
        <CardHeader title="League packages" subtitle="Each league's own passes, made in its office. The platform keeps its fee on them." />
        {byLeague.size ? [...byLeague.entries()].map(([name, rows]) => (
          <div key={name} className="border-b border-slate-100 last:border-b-0">
            <h3 className="bg-slate-50 px-5 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{name}</h3>
            <PackageRows packages={rows} stats={stats} href={href} tz={timezone} empty={null} />
          </div>
        )) : <p className="px-5 py-8 text-center text-sm text-slate-500">No league sells its own package yet. League admins add them from the Store page of their office.</p>}
      </Card>
    </>
  );
}
