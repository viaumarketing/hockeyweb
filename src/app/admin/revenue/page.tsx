import { ArrowRightLeft, Building2, Landmark, Package } from 'lucide-react';
import { StatTile } from '@/components/admin/StatTile';
import { ColumnChart, SplitBar } from '@/components/commerce/charts';
import { Card, CardHeader } from '@/components/ui/Card';
import { Select } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { hoursLabel, monthLabel, revenueByMonth, revenueShare } from '@/lib/commerce/reports';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { todayIn } from '@/lib/dates';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Revenue share' };

function lastMonths(current: string, n: number): string[] {
  const [y, m] = current.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

export default async function RevenueAdmin({ searchParams }: PageProps<'/admin/revenue'>) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const { timezone } = await getGeneralSettings();
  const current = todayIn(timezone).slice(0, 7);
  const months = lastMonths(current, 13);
  const month = typeof sp.month === 'string' && months.includes(sp.month) ? sp.month : months[1];
  const [share, byMonth] = await Promise.all([revenueShare(month), revenueByMonth(12)]);
  const cur = share.currency;
  const money = (c: number) => formatMoney(c, cur);
  const ownGross = share.leagues.reduce((a, l) => a + l.ownGross, 0);
  const fees = share.leagues.reduce((a, l) => a + l.fee, 0);
  const rows = share.leagues
    .map(l => ({ ...l, due: l.payout + l.ownNet }))
    .filter(l => l.due !== 0 || l.seconds > 0 || l.ownGross !== 0)
    .sort((a, b) => b.due - a.due);
  const top = rows.slice(0, 7);
  const rest = rows.slice(7);
  const parts = [
    ...top.map(l => ({ key: String(l.leagueId), name: l.name, value: l.due, note: `${hoursLabel(l.seconds)} watched` })),
    ...(rest.length ? [{ key: 'other', name: `${rest.length} other leagues`, value: rest.reduce((a, l) => a + l.due, 0) }] : []),
  ];
  const so = month === current ? ' so far' : '';
  return (
    <>
      <PageHeader
        title="Revenue share"
        subtitle={`${share.sharePct}% of what each platform package takes in goes to the leagues it covers, split by how long its buyers watched each league. Leagues keep what they sell themselves, less the platform's ${share.feePct}% fee.`}
        actions={
          <form action="/admin/revenue" className="flex items-center gap-2">
            <label htmlFor="month" className="text-sm font-medium text-slate-600">Month</label>
            <Select id="month" name="month" defaultValue={month} className="w-48">
              {months.map(m => <option key={m} value={m}>{monthLabel(m, true)}{m === current ? ' (so far)' : ''}</option>)}
            </Select>
            <button type="submit" className="h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast hover:brightness-110">Show</button>
          </form>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label={`Platform packages${so}`} value={money(share.platformNet)} icon={<Package />} hint="Net of refunds" />
        <StatTile label="To the leagues" value={money(share.pool)} icon={<ArrowRightLeft />} hint={`${share.sharePct}% of the packages' revenue`} />
        <StatTile label="Leagues' own sales" value={money(ownGross)} icon={<Building2 />} hint={`${money(fees)} in platform fees`} />
        <StatTile label="The platform keeps" value={money(share.platformNet - share.pool + fees)} icon={<Landmark />} hint="Before Stripe's fees" />
      </div>

      <Card className="mt-6">
        <CardHeader title={`What each league is owed · ${monthLabel(month, true)}${so}`} subtitle="Its share of the platform packages, plus its own sales less the fee." />
        <div className="p-5">
          {parts.length && parts.some(p => p.value > 0)
            ? <SplitBar caption={`Owed to each league, ${monthLabel(month, true)}`} unit="money" currency={cur} parts={parts} />
            : <p className="py-4 text-center text-sm text-slate-500">Nothing is owed for this month.</p>}
        </div>
        {rows.length > 0 && (
          <div className="relative overflow-x-auto border-t border-slate-100">
            <table className="data-table w-full text-sm">
              <thead>
                <tr><th>League</th><th className="num">Watched</th><th className="num">Share</th><th className="num">From packages</th><th className="num">Own sales</th><th className="num">Fee</th><th className="num">Owed</th></tr>
              </thead>
              <tbody>
                {rows.map(l => (
                  <tr key={l.leagueId}>
                    <td className="font-medium text-slate-900">{l.name}</td>
                    <td className="num whitespace-nowrap">{hoursLabel(l.seconds)}</td>
                    <td className="num">{(l.share * 100).toFixed(1)}%</td>
                    <td className="num">{money(l.payout)}</td>
                    <td className="num">{money(l.ownGross)}</td>
                    <td className="num">{l.fee ? `−${money(l.fee)}` : money(0)}</td>
                    <td className="num font-semibold text-slate-900">{money(l.due)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-slate-900">
                  <td>All leagues</td>
                  <td className="num whitespace-nowrap">{hoursLabel(share.totalSeconds)}</td>
                  <td className="num">100%</td>
                  <td className="num">{money(share.pool)}</td>
                  <td className="num">{money(ownGross)}</td>
                  <td className="num">−{money(fees)}</td>
                  <td className="num">{money(rows.reduce((a, l) => a + l.due, 0))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>

      <Card className="mt-6">
        <CardHeader title="Platform packages" subtitle="How each package's share was split." />
        {share.packages.length ? (
          <div className="relative overflow-x-auto">
            <table className="data-table w-full text-sm">
              <thead><tr><th>Package</th><th className="num">Net</th><th className="num">To leagues</th><th className="num">Watched</th><th>Split</th></tr></thead>
              <tbody>
                {share.packages.map(p => (
                  <tr key={p.packageId}>
                    <td className="font-medium text-slate-900">{p.name}</td>
                    <td className="num">{money(p.net)}</td>
                    <td className="num">{money(p.pool)}</td>
                    <td className="num whitespace-nowrap">{hoursLabel(p.seconds)}</td>
                    <td className="text-slate-600">{p.byViews ? 'By watch time' : 'Evenly (nobody watched)'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="px-5 py-6 text-sm text-slate-500">No platform package sold this month.</p>}
      </Card>

      <Card className="mt-6">
        <CardHeader title="Revenue by month" subtitle={`Net of refunds, in ${byMonth.currency.toUpperCase()}`} />
        <div className="p-5">
          <ColumnChart
            caption="Net revenue by month, by source"
            unit="money"
            currency={byMonth.currency}
            series={[{ name: 'Platform packages' }, { name: 'League packages' }, { name: 'Game passes' }]}
            columns={byMonth.months.map(m => ({ key: m.month, label: monthLabel(m.month).slice(0, 3), title: monthLabel(m.month, true), values: [m.platform, m.league, m.passes] }))}
          />
        </div>
      </Card>
    </>
  );
}
