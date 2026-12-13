import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Gift } from 'lucide-react';
import { Fact, SalesList } from '@/components/admin/bits';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { LeagueRole } from '@/db/schema/leagues';
import { isPlatformOwner, ROLE_LABELS } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { userById } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { stripeMode } from '@/lib/stripe';
import { setDisabledAction, setRoleAction } from '../actions';
import { LockoutCard } from './LockoutCard';

export async function generateMetadata({ params }: PageProps<'/admin/users/[id]'>) {
  const u = await userById(Number((await params).id));
  return { title: u ? u.user.name || u.user.email : 'Person' };
}

export default async function UserAdmin({ params }: PageProps<'/admin/users/[id]'>) {
  const viewer = await requirePlatformAdmin();
  const data = await userById(Number((await params).id));
  if (!data) notFound();
  const { user: u, memberships, purchases, sessions } = data;
  const { timezone } = await getGeneralSettings();
  const owner = isPlatformOwner(viewer);
  const self = u.id === viewer.id;
  const stripeCustomer = u.stripeCustomerId && u.stripeMode === stripeMode() ? u.stripeCustomerId : null;
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/users', label: 'People & roles' }, { label: u.name || u.email }]}
        title={<span className="flex items-center gap-3"><Avatar name={u.name || u.email} photoKey={u.avatarKey} size={44} /><span className="min-w-0 break-words">{u.name || u.email}</span></span>}
        subtitle={u.name ? u.email : undefined}
        eyebrow={<span className="flex flex-wrap gap-2">
          {u.platformRole === 'owner' && <Badge tone="brand">Platform owner</Badge>}
          {u.platformRole === 'admin' && <Badge tone="blue">Platform admin</Badge>}
          {u.disabledAt && <Badge tone="red">Turned off</Badge>}
          {!u.platformRole && !u.disabledAt && <span>Account</span>}
        </span>}
        actions={<ButtonLink href={`/admin/sales/comp?email=${encodeURIComponent(u.email)}`} variant="secondary" icon={<Gift className="size-4" />}>Give access</ButtonLink>}
      />
      {u.disabledAt && <Notice tone="danger" className="mb-6" title="This account is turned off">It can't sign in, since {shortDate(u.disabledAt, timezone)}.</Notice>}

      <dl className="mb-6 grid grid-cols-2 gap-4 rounded-card border border-slate-200 bg-white p-4 sm:grid-cols-3 lg:grid-cols-6">
        <Fact label="Joined">{shortDate(u.createdAt, timezone)}</Fact>
        <Fact label="Last signed in">{u.lastLoginAt ? shortDate(u.lastLoginAt, timezone) : 'Never'}</Fact>
        <Fact label="Email">{u.emailVerifiedAt ? 'Confirmed' : 'Not confirmed'}</Fact>
        <Fact label="Sign-in">{u.passwordHash ? 'Password' : 'Emailed links'}{u.totpEnabledAt ? ' + two-step' : ''}</Fact>
        <Fact label="Signed in on">{sessions} {sessions === 1 ? 'device' : 'devices'}</Fact>
        <Fact label="At Stripe">{stripeCustomer ?? '—'}</Fact>
      </dl>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Purchases" action={<Link href={`/admin/sales?q=${encodeURIComponent(u.email)}`} className="link text-sm">In sales</Link>} />
            <SalesList rows={purchases.filter(p => p.status !== 'pending')} tz={timezone} href={id => `/admin/sales/${id}`} empty="Nothing bought or given yet." />
          </Card>
          <Card>
            <CardHeader title="Leagues" subtitle="Roles in league offices." />
            {memberships.length ? (
              <ul className="divide-y divide-slate-100">
                {memberships.map(m => (
                  <li key={m.id} className="flex items-center justify-between gap-3 px-5 py-3">
                    <Link href={`/admin/leagues/${m.leagueId}`} className="font-medium text-slate-900 hover:underline">{m.league}</Link>
                    <Badge tone={m.role === 'admin' ? 'brand' : 'neutral'}>{ROLE_LABELS[m.role as LeagueRole] ?? m.role}</Badge>
                  </li>
                ))}
              </ul>
            ) : <p className="px-5 py-5 text-sm text-slate-500">No role in any league.</p>}
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Platform role" />
            <div className="space-y-3 p-5 text-sm">
              <p className="text-slate-600">Admins run every league, the store and the console. Owners also choose the platform team.</p>
              {owner && !self ? (
                <form action={setRoleAction} className="space-y-3">
                  <input type="hidden" name="userId" value={u.id} />
                  <Select name="role" defaultValue={u.platformRole ?? ''} aria-label="Platform role">
                    <option value="">No platform role</option>
                    <option value="admin">Platform admin</option>
                    <option value="owner">Platform owner</option>
                  </Select>
                  <SubmitButton size="sm" className="w-full" confirm="Change this person's platform role?">Save role</SubmitButton>
                </form>
              ) : (
                <p className="rounded-lg bg-slate-50 px-3 py-2 text-slate-600">
                  {self ? "You can't change your own role: ask another owner." : 'Only an owner can change platform roles.'}
                </p>
              )}
            </div>
          </Card>
          <Card>
            <CardHeader title="Account" />
            <div className="space-y-3 p-5 text-sm">
              {u.disabledAt ? (
                <>
                  <p className="text-slate-600">Turn it back on and they can sign in again.</p>
                  <form action={setDisabledAction}>
                    <input type="hidden" name="userId" value={u.id} />
                    <input type="hidden" name="disabled" value="0" />
                    <SubmitButton variant="secondary" size="sm" className="w-full">Turn the account back on</SubmitButton>
                  </form>
                </>
              ) : (
                <>
                  <p className="text-slate-600">A turned-off account is signed out everywhere and can&apos;t sign in. Its purchases keep running: cancel them from their sales.</p>
                  <form action={setDisabledAction}>
                    <input type="hidden" name="userId" value={u.id} />
                    <input type="hidden" name="disabled" value="1" />
                    <SubmitButton variant="danger" size="sm" className="w-full" disabled={self || (!!u.platformRole && !owner)}
                      confirm={`Turn off ${u.email}? They are signed out now and can't sign in.`}>
                      Turn the account off
                    </SubmitButton>
                  </form>
                  {self && <p className="text-xs text-slate-500">You can&apos;t turn off your own account.</p>}
                  {!self && u.platformRole && !owner && <p className="text-xs text-slate-500">Only an owner can turn off a platform admin.</p>}
                </>
              )}
            </div>
          </Card>
          <LockoutCard userId={u.id} email={u.email} twoStepOn={!!u.totpEnabledAt} verified={!!u.emailVerifiedAt}
            why={self ? 'This is your account: change your sign-in on your account page.' : u.platformRole && !owner ? 'Only an owner can change a platform admin’s sign-in.' : null} />
        </div>
      </div>
    </>
  );
}
