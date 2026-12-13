import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink, LayoutDashboard } from 'lucide-react';
import { ActionForm, FormField, FormFieldset } from '@/components/admin/ActionForm';
import { Fact, LEAGUE_STATUS } from '@/components/admin/bits';
import { LeagueBillingCard } from '@/components/billing/LeagueBillingCard';
import { coverageText } from '@/components/commerce/PackageAdmin';
import { ChoiceCard } from '@/components/commerce/PackageForm';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Checkbox, Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { ROLE_LABELS } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages, platformPackagesCovering } from '@/lib/commerce/catalog';
import { consoleLeagues, leagueMembersOf } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { hoursLabel } from '@/lib/commerce/reports';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { formatMoney } from '@/lib/money';
import type { LeagueRole } from '@/db/schema/leagues';
import { addAdminAction, removeMemberAction, saveListingAction } from '../actions';

async function load(idParam: string) {
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) return null;
  return (await consoleLeagues()).find(l => l.id === id) ?? null;
}

export async function generateMetadata({ params }: PageProps<'/admin/leagues/[id]'>) {
  return { title: (await load((await params).id))?.name ?? 'League' };
}

export default async function LeagueAdmin({ params }: PageProps<'/admin/leagues/[id]'>) {
  await requirePlatformAdmin();
  const league = await load((await params).id);
  if (!league) notFound();
  const [members, covering, own, { timezone }, store] = await Promise.all([
    leagueMembersOf(league.id), platformPackagesCovering(league.id), allPackages({ ownerLeagueId: league.id }), getGeneralSettings(), getStoreSettings(),
  ]);
  const st = LEAGUE_STATUS[league.status] ?? LEAGUE_STATUS.active;
  const packages = [...covering, ...own];
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/leagues', label: 'Leagues' }, { label: league.name }]}
        eyebrow={<span className="flex items-center gap-2"><Badge tone={st.tone}>{st.label}</Badge>{league.status === 'active' && !league.listed && <Badge>Not in the directory</Badge>}</span>}
        title={<span className="flex items-center gap-3"><LeagueMark league={league} size={44} />{league.name}</span>}
        subtitle={[league.level, league.region].filter(Boolean).join(' · ') || undefined}
        actions={<>
          <ButtonLink href={`/office/${league.slug}`} variant="secondary" icon={<LayoutDashboard className="size-4" />}>Open its office</ButtonLink>
          <ButtonLink href={`/${league.slug}`} variant="ghost" icon={<ExternalLink className="size-4" />}>Its site</ButtonLink>
        </>}
      />

      <dl className="mb-6 grid grid-cols-2 gap-4 rounded-card border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <Fact label="Teams">{league.teams}</Fact>
        <Fact label="Staff">{league.staff}</Fact>
        <Fact label="Own sales, 30 days">{formatMoney(league.sales30, store.currency)}</Fact>
        <Fact label="Watched, 30 days">{hoursLabel(league.watched30)}</Fact>
      </dl>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader title="Admins and staff" subtitle="Admins run the league office. Other roles are given from the office." />
          {members.length ? (
            <ul className="divide-y divide-slate-100">
              {members.map(m => (
                <li key={m.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-slate-900">
                      <Link href={`/admin/users/${m.userId}`} className="hover:underline">{m.name || m.email}</Link>
                    </p>
                    <p className="truncate text-xs text-slate-500">{m.name ? `${m.email} · ` : ''}since {shortDate(m.createdAt, timezone)}</p>
                  </div>
                  <Badge tone={m.role === 'admin' ? 'brand' : 'neutral'}>{ROLE_LABELS[m.role as LeagueRole] ?? m.role}</Badge>
                  <form action={removeMemberAction}>
                    <input type="hidden" name="leagueId" value={league.id} />
                    <input type="hidden" name="memberId" value={m.id} />
                    <SubmitButton variant="ghost" size="xs" className="text-red-700 hover:bg-red-50" confirm={`Remove ${m.email} as ${(ROLE_LABELS[m.role as LeagueRole] ?? m.role).toLowerCase()} of the ${league.name}?`}>
                      Remove
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          ) : <p className="px-5 py-6 text-sm text-slate-500">Nobody runs this league yet. Add its first admin below.</p>}
          <div className="border-t border-slate-100 px-5 py-4">
            <ActionForm action={addAdminAction.bind(null, league.id)} aria-label="Add an admin">
              <FormField name="email" label="Add an admin" hint="They get an email with a link to the office. A new address gets an account.">
                <div className="flex gap-2">
                  <Input id="email" name="email" type="email" required placeholder="name@example.com" className="min-w-0 flex-1" autoComplete="off" />
                  <SubmitButton pendingText="Adding…">Add</SubmitButton>
                </div>
              </FormField>
            </ActionForm>
          </div>
        </Card>

        <div className="space-y-6">
          <LeagueBillingCard league={{ id: league.id, name: league.name, timezone }} />

          <Card>
            <CardHeader title="Visibility" />
            <ActionForm action={saveListingAction.bind(null, league.id)} className="space-y-4 p-5" aria-label="Visibility">
              <FormFieldset name="status" legend="Its site is">
                <div className="space-y-2">
                  {Object.entries(LEAGUE_STATUS).map(([k, v]) => (
                    <ChoiceCard key={k} name="status" value={k} defaultChecked={league.status === k} title={v.label} detail={v.detail} />
                  ))}
                </div>
              </FormFieldset>
              <Checkbox name="listed" defaultChecked={league.listed} label="In the league directory" hint="When it's public." />
              <FormField name="sortOrder" label="Order in lists" hint="Lower numbers come first.">
                <Input id="sortOrder" name="sortOrder" type="number" min={-1000} max={1000} defaultValue={league.sortOrder} className="w-28" />
              </FormField>
              <div className="flex justify-end"><SubmitButton pendingText="Saving…">Save</SubmitButton></div>
            </ActionForm>
          </Card>

          <Card>
            <CardHeader title="Packages" subtitle="What buyers can get for this league." />
            {packages.length ? (
              <ul className="divide-y divide-slate-100">
                {packages.map(p => (
                  <li key={p.id} className="px-5 py-3">
                    <Link href={`/admin/packages/${p.id}`} className="font-medium text-slate-900 hover:underline">{p.name}</Link>
                    <p className="text-xs text-slate-500">{p.ownerLeagueId ? 'Its own package' : coverageText(p)} · {p.status === 'active' ? 'on sale' : p.status}</p>
                  </li>
                ))}
              </ul>
            ) : <p className="px-5 py-4 text-sm text-slate-500">No package covers it yet.</p>}
          </Card>
        </div>
      </div>
    </>
  );
}
