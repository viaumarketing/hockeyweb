import { notFound } from 'next/navigation';
import { ArrowRightLeft, Clock, Eye, Wallet } from 'lucide-react';
import { StatTile } from '@/components/admin/StatTile';
import { BarList, ColumnChart } from '@/components/commerce/charts';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { requireLeagueAdmin } from '@/lib/auth/viewer';
import { hoursLabel, monthLabel, revenueByMonth, revenueByPackage, revenueShare, watchTime } from '@/lib/commerce/reports';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { formatDay, todayIn } from '@/lib/dates';
import { getLeagueBySlug } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Reports' };

const prevMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

export default async function LeagueReports({ params }: PageProps<'/office/[league]/reports'>) {
  const league = await getLeagueBySlug((await params).league);
  if (!league) notFound();
  await requireLeagueAdmin(league.id);
  const { timezone } = await getGeneralSettings();
  const thisMonth = todayIn(timezone).slice(0, 7);
  const lastMonth = prevMonth(thisMonth);
  const [byMonth, byPackage, watch, shareNow, shareLast] = await Promise.all([
    revenueByMonth(12, { leagueId: league.id }), revenueByPackage(90, { leagueId: league.id }), watchTime(league.id, 90),
    revenueShare(thisMonth), revenueShare(lastMonth),
  ]);
  const cur = byMonth.currency;
  const money = (c: number) => formatMoney(c, cur);
  const mine = (r: typeof shareNow) => r.leagues.find(l => l.leagueId === league.id) ?? { payout: 0, ownGross: 0, fee: 0, ownNet: 0, seconds: 0, share: 0 };
  const now = mine(shareNow);
  const last = mine(shareLast);
  const months = [
    { key: lastMonth, label: `${monthLabel(lastMonth, true)}`, r: last, report: shareLast },
    { key: thisMonth, label: `${monthLabel(thisMonth, true)} so far`, r: now, report: shareNow },
  ];
  return (
    <>
      <PageHeader title="Reports" subtitle={`The ${league.name}'s sales, what the platform's packages owe it, and what fans watch.`} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label={`Owed for ${monthLabel(lastMonth, true)}`} value={money(last.payout + last.ownNet)} icon={<Wallet />} hint="Share of platform packages + your sales, less the fee" />
        <StatTile label={`${monthLabel(thisMonth, true)} so far`} value={money(now.payout + now.ownNet)} icon={<ArrowRightLeft />} hint="An estimate until the month ends" />
        <StatTile label="Watched, 90 days" value={hoursLabel(watch.total)} icon={<Clock />} />
        <StatTile label="Viewers, 90 days" value={watch.viewers.toLocaleString('en-CA')} icon={<Eye />} hint="Different people and devices" />
      </div>

      <Card className="mt-6">
        <CardHeader title="Your revenue share" subtitle={`${shareNow.sharePct}% of each platform package goes to the leagues it covers, by watch time. You keep your own sales, less the platform's ${shareNow.feePct}% fee.`} />
        <div className="relative overflow-x-auto">
          <table className="data-table w-full text-sm">
            <thead><tr><th>Month</th><th className="num">Your games watched</th><th className="num">Your share</th><th className="num">From packages</th><th className="num">Your sales</th><th className="num">Fee</th><th className="num">Owed</th></tr></thead>
            <tbody>
              {months.map(m => (
                <tr key={m.key}>
                  <td className="whitespace-nowrap font-medium text-slate-900">{m.label}</td>
                  <td className="num whitespace-nowrap">{hoursLabel(m.r.seconds)}</td>
                  <td className="num">{(m.r.share * 100).toFixed(1)}%</td>
                  <td className="num">{money(m.r.payout)}</td>
                  <td className="num">{money(m.r.ownGross)}</td>
                  <td className="num">{m.r.fee ? `−${money(m.r.fee)}` : money(0)}</td>
                  <td className="num font-semibold text-slate-900">{money(m.r.payout + m.r.ownNet)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
          “Your share” is of the {money(shareLast.pool)} the platform&apos;s packages owe all leagues for {monthLabel(lastMonth, true)}. Refunds are taken off; Stripe&apos;s fees are the platform&apos;s.
        </p>
      </Card>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader title="Your sales by month" subtitle={`Your packages and game passes, net of refunds, in ${cur.toUpperCase()}`} />
          <div className="p-5">
            <ColumnChart
              caption="The league's own sales by month"
              unit="money"
              currency={cur}
              series={[{ name: 'Your packages' }, { name: 'Game passes' }]}
              columns={byMonth.months.map(m => ({ key: m.month, label: monthLabel(m.month).slice(0, 3), title: monthLabel(m.month, true), values: [m.league, m.passes] }))}
            />
          </div>
        </Card>
        <Card>
          <CardHeader title="What sold" subtitle="Last 90 days, net" />
          <div className="p-5">
            <BarList caption="Net sales by package, last 90 days" unit="money" currency={cur}
              rows={byPackage.slice(0, 8).map(p => ({ key: `${p.packageId ?? p.name}`, label: p.name, value: p.net, note: `${p.sales} ${p.sales === 1 ? 'sale' : 'sales'}` }))}
              empty="Nothing sold in the last 90 days." />
          </div>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Most-watched games" subtitle="Last 90 days, live and replays" />
          <div className="p-5">
            <BarList caption="Hours watched by game, last 90 days" unit="hours"
              rows={watch.games.map(g => ({ key: String(g.gameId), label: `${g.label} · ${formatDay(g.date, 'short')}`, value: g.seconds, note: `${g.viewers} ${g.viewers === 1 ? 'viewer' : 'viewers'}`, href: `/${league.slug}/games/${g.gameId}` }))}
              empty="No video watched in the last 90 days." />
          </div>
        </Card>
        <Card>
          <CardHeader title="Watch time by team" subtitle="Hours of games each team played in" />
          <div className="p-5">
            <BarList caption="Hours watched by team, last 90 days" unit="hours"
              rows={watch.teams.map(t => ({ key: String(t.teamId), label: t.name, value: t.seconds, note: `${t.games} ${t.games === 1 ? 'game' : 'games'}` }))}
              empty="No video watched in the last 90 days." />
          </div>
        </Card>
      </div>
    </>
  );
}
