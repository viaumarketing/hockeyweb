import Link from 'next/link';
import { Download, Gift } from 'lucide-react';
import { SalesList } from '@/components/admin/bits';
import { Pager } from '@/components/admin/StatTile';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { allPackages, leagueChoices } from '@/lib/commerce/catalog';
import { PAGE_SIZE, salesFilterFrom, salesList, salesTotals } from '@/lib/commerce/console';
import { PURCHASE_KINDS, PURCHASE_STATUSES, SOURCE_LABELS, STATUS_LABELS } from '@/lib/commerce/labels';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Sales & subscribers' };

const label = 'mb-1 block text-xs font-medium text-slate-500';

export default async function SalesAdmin({ searchParams }: PageProps<'/admin/sales'>) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const f = salesFilterFrom(sp);
  const [{ rows, total }, totals, packages, leagues, { timezone }] = await Promise.all([
    salesList(f), salesTotals(f), allPackages(), leagueChoices(), getGeneralSettings(),
  ]);
  const qs = (page?: number) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...f, page: page && page > 1 ? page : undefined })) if (v != null && v !== '' && k !== 'page') p.set(k, String(v));
    if (page && page > 1) p.set('page', String(page));
    return p.toString();
  };
  const filtered = Object.entries(f).some(([k, v]) => k !== 'page' && v != null && v !== '');
  const net = totals.map(t => formatMoney(t.paid - t.refunded, t.currency)).join(' + ') || formatMoney(0, 'cad');
  return (
    <>
      <PageHeader
        title="Sales & subscribers"
        subtitle="Every package, pass and gift: who has it, where it stands, and what it brought in."
        actions={<>
          <ButtonLink href={`/admin/sales/export${qs() ? `?${qs()}` : ''}`} variant="secondary" icon={<Download className="size-4" />} prefetch={false}>CSV</ButtonLink>
          <ButtonLink href="/admin/sales/comp" icon={<Gift className="size-4" />}>Give access</ButtonLink>
        </>}
      />
      <form action="/admin/sales" className="card mb-4 grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6">
        <div className="col-span-2 sm:col-span-3 lg:col-span-2">
          <label htmlFor="q" className={label}>Search</label>
          <Input id="q" name="q" type="search" defaultValue={f.q ?? ''} placeholder="Email, package or code" />
        </div>
        <div>
          <label htmlFor="status" className={label}>Status</label>
          <Select id="status" name="status" defaultValue={f.status ?? ''}>
            <option value="">Any</option>
            {PURCHASE_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s] ?? s}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="kind" className={label}>Kind</label>
          <Select id="kind" name="kind" defaultValue={f.kind ?? ''}>
            <option value="">Any</option>
            {Object.entries(PURCHASE_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="packageId" className={label}>Package</label>
          <Select id="packageId" name="packageId" defaultValue={f.packageId ? String(f.packageId) : ''}>
            <option value="">Any</option>
            {packages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="leagueId" className={label}>League&apos;s money</label>
          <Select id="leagueId" name="leagueId" defaultValue={f.leagueId ? String(f.leagueId) : ''}>
            <option value="">Any</option>
            {leagues.map(l => <option key={l.id} value={l.id}>{l.shortName || l.name}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="source" className={label}>Through</label>
          <Select id="source" name="source" defaultValue={f.source ?? ''}>
            <option value="">Any</option>
            {Object.entries(SOURCE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
        </div>
        <div>
          <label htmlFor="from" className={label}>Bought from</label>
          <Input id="from" name="from" type="date" defaultValue={f.from ?? ''} />
        </div>
        <div>
          <label htmlFor="to" className={label}>To</label>
          <Input id="to" name="to" type="date" defaultValue={f.to ?? ''} />
        </div>
        <div className="col-span-2 flex items-end justify-end gap-2 sm:col-span-1 lg:col-span-2">
          {filtered && <Link href="/admin/sales" className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Clear</Link>}
          <button type="submit" className="h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast hover:brightness-110">Show</button>
        </div>
      </form>
      <p className="mb-2 text-sm text-slate-600">
        <span className="font-semibold text-slate-900">{total.toLocaleString('en-CA')}</span> {total === 1 ? 'sale' : 'sales'}
        {' · '}<span className="font-semibold text-slate-900">{net}</span> net of refunds
      </p>
      <Card>
        <SalesList rows={rows} tz={timezone} href={id => `/admin/sales/${id}`} empty={filtered ? 'No sales match these filters.' : 'No sales yet.'} />
        <Pager page={f.page ?? 1} total={total} size={PAGE_SIZE} href={p => `/admin/sales?${qs(p)}`} />
      </Card>
    </>
  );
}
