import { CompForm } from '@/components/commerce/CompForm';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages, leagueChoices } from '@/lib/commerce/catalog';
import { compAction } from '../actions';

export const metadata = { title: 'Give access' };

export default async function GiveAccess({ searchParams }: PageProps<'/admin/sales/comp'>) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const email = typeof sp.email === 'string' ? sp.email.slice(0, 254) : '';
  const [packages, leagues] = await Promise.all([allPackages(), leagueChoices()]);
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/sales', label: 'Sales & subscribers' }, { label: 'Give access' }]}
        title="Give access"
        subtitle="Free access for a scout, a billet family, the media or a make-good. It counts as a gift, not a sale."
      />
      <div className="card max-w-3xl p-5">
        <CompForm
          action={compAction}
          email={email}
          targets={[
            { group: 'A package', options: packages.filter(p => p.status !== 'archived').map(p => ({ value: `pkg:${p.id}`, label: p.ownerLeagueId ? `${p.name} (${p.leagues[0]?.shortName || p.leagues[0]?.name || 'league'})` : p.name })) },
            { group: "Everything in one league", options: leagues.filter(l => l.status !== 'archived').map(l => ({ value: `league:${l.id}`, label: l.name })) },
          ]}
        />
      </div>
    </>
  );
}
