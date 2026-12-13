import Link from 'next/link';
import { ChevronRight, Search } from 'lucide-react';
import { Pager } from '@/components/admin/StatTile';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { PAGE_SIZE, searchUsers } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';

export const metadata = { title: 'People & roles' };

const FILTERS = [
  { key: '', label: 'Everyone' },
  { key: 'admins', label: 'Platform team' },
  { key: 'staff', label: 'League staff' },
  { key: 'buyers', label: 'Watching with a purchase' },
  { key: 'disabled', label: 'Turned off' },
];

export default async function UsersAdmin({ searchParams }: PageProps<'/admin/users'>) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const q = typeof sp.q === 'string' ? sp.q.slice(0, 100) : '';
  const filter = typeof sp.filter === 'string' && FILTERS.some(x => x.key === sp.filter) ? sp.filter : '';
  const page = Math.max(1, Number(sp.page) || 1);
  const [{ rows, total }, { timezone }] = await Promise.all([searchUsers({ q, filter, page }), getGeneralSettings()]);
  const url = (o: { filter?: string; page?: number }) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    const fl = o.filter ?? filter;
    if (fl) p.set('filter', fl);
    if (o.page && o.page > 1) p.set('page', String(o.page));
    const s = p.toString();
    return `/admin/users${s ? `?${s}` : ''}`;
  };
  return (
    <>
      <PageHeader title="People & roles" subtitle="Find an account, see what it can do and what it bought, and manage the platform team." />
      <form role="search" className="mb-4 flex gap-2" action="/admin/users">
        {filter && <input type="hidden" name="filter" value={filter} />}
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input name="q" type="search" defaultValue={q} placeholder="Name or email" aria-label="Search people" className="pl-9" />
        </div>
        <button type="submit" className="rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast hover:brightness-110">Search</button>
      </form>
      <PillLinks className="mb-4" items={FILTERS.map(x => ({ href: url({ filter: x.key, page: 1 }), label: x.label, active: filter === x.key }))} />
      <Card>
        {rows.length ? (
          <ul className="divide-y divide-slate-100">
            {rows.map(u => (
              <li key={u.id}>
                <Link href={`/admin/users/${u.id}`} className="group flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
                  <Avatar name={u.name || u.email} size={36} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-medium text-slate-900 group-hover:underline">{u.name || u.email}</span>
                      {u.platformRole === 'owner' && <Badge tone="brand">Owner</Badge>}
                      {u.platformRole === 'admin' && <Badge tone="blue">Platform admin</Badge>}
                      {u.disabledAt && <Badge tone="red">Turned off</Badge>}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {u.name ? `${u.email} · ` : ''}joined {shortDate(u.createdAt, timezone)}
                      {u.lastLoginAt ? ` · last in ${shortDate(u.lastLoginAt, timezone)}` : ' · never signed in'}
                    </p>
                  </div>
                  <div className="hidden shrink-0 gap-2 sm:flex">
                    {u.leagues > 0 && <Badge>{u.leagues} {u.leagues === 1 ? 'league' : 'leagues'}</Badge>}
                    {u.active > 0 && <Badge tone="green">{u.active} active</Badge>}
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="px-5 py-10 text-center text-sm text-slate-500">{q ? `Nobody matches “${q}”.` : 'Nobody here yet.'}</p>}
        <Pager page={page} total={total} size={PAGE_SIZE} href={p => url({ page: p })} />
      </Card>
    </>
  );
}
