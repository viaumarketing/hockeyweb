// One official's games and pay for the dates picked: what each game pays (the league's fee or the
// one set on the crew, and expenses), paid or not; mark the unpaid ones paid, take back a payment
// marked by mistake, and open a game to set its fee and expenses. League admins only.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CheckCircle2, Undo2 } from 'lucide-react';
import { PayRangePicker } from '@/components/office/PayRange';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatStamp, formatTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeAdmin, qs, toId } from '@/lib/office/context';
import { roleName } from '@/lib/office/crews';
import { leagueOfficial, money, officiatingOf, payRows } from '@/lib/office/officials';
import { gameTypeName, payRange, payReport, rangeLabel, rangeQuery } from '@/lib/people/official-pay';
import { markGameUnpaid, markOfficialPaid } from '../../actions';

export const metadata: Metadata = { title: 'Official’s pay' };

export default async function OfficialPayPage({ params, searchParams }: PageProps<'/office/[league]/officials/pay/[id]'>) {
  const { league: slug, id } = await params;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const off = await leagueOfficial(o.league.id, toId(id));
  if (!off) notFound();
  const b = o.base;
  const today = todayIn(o.league.timezone);
  const range = payRange({ range: qs(sp.range), from: qs(sp.from), to: qs(sp.to) }, today);
  const officiating = officiatingOf(o.league);
  const [rows, tm] = await Promise.all([payRows(o.league.id, range.from, range.to, off.id), leagueTeams(o.league.id)]);
  const report = payReport(rows, officiating, today);
  const p = report.officials[0];
  const t = report.totals;
  const name = `${off.firstName} ${off.lastName}`;
  const m = (cents: number) => money(cents, officiating);
  const when = rangeLabel(range.from, range.to);
  const q = rangeQuery(range);
  const here = `${b}/officials/pay/${off.id}?${q}`;
  const abbr = (teamId: number) => tm.get(teamId)?.abbr ?? '?';

  return (
    <>
      <PageHeader
        eyebrow={`${roleName(off.role)}${off.number ? ` · #${off.number}` : ''}`}
        title={name}
        subtitle="Their games and pay. A fee set on a game’s crew comes before the league’s fee; cancelled and postponed games don’t pay."
        crumbs={[{ href: `${b}/officials`, label: 'Officials' }, { href: `${b}/officials/pay?${q}`, label: 'Pay' }, { label: name }]}
        actions={<Link href={`${b}/officials/${off.id}`} className="text-sm font-semibold text-brand hover:underline">Official’s page</Link>}
      />
      <div className="mb-5"><PayRangePicker path={`${b}/officials/pay/${off.id}`} range={range} today={today} /></div>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Games worked" value={t.games} hint={when} />
        <Stat label="Total" value={m(t.total)} hint={`${m(t.fees)} fees · ${m(t.expenses)} expenses`} />
        <Stat label="Paid" value={m(t.paid)} hint={`${t.paidGames} game${t.paidGames === 1 ? '' : 's'}`} />
        <Stat label="Unpaid" value={m(t.unpaid)} hint={`${t.unpaidGames} game${t.unpaidGames === 1 ? '' : 's'}`} />
      </div>

      <Card>
        <CardHeader
          title={when}
          subtitle={p ? `${p.lines.length} game${p.lines.length === 1 ? '' : 's'} on their schedule` : undefined}
          action={t.unpaidGames > 0 ? (
            <form action={markOfficialPaid.bind(null, slug, off.id, q)}>
              <SubmitButton size="sm" icon={<CheckCircle2 className="size-4" aria-hidden />} pendingText="Marking…"
                confirm={`Mark ${name}’s ${t.unpaidGames} unpaid game${t.unpaidGames === 1 ? '' : 's'} of ${when} paid? ${m(t.unpaid)}.`}>
                Mark paid
              </SubmitButton>
            </form>
          ) : undefined}
        />
        {p?.lines.length ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th><th>Game</th><th>Type</th><th>Role</th><th className="num">Fee</th><th className="num">Expenses</th><th className="num">Total</th><th>Status</th><th><span className="sr-only">Change</span></th>
                </tr>
              </thead>
              <tbody>
                {p.lines.map(l => {
                  const r = l.row;
                  const off2 = l.state !== 'worked';
                  return (
                    <tr key={`${r.gameId}:${r.role}`} className={off2 ? 'text-slate-400' : undefined}>
                      <td className="whitespace-nowrap">{formatDay(r.date, 'short')} <span className="text-xs text-slate-500">{formatTime(r.time)}</span></td>
                      <td><Link href={`${b}/games/${r.gameId}`} className="font-medium hover:underline">{abbr(r.awayTeamId)} at {abbr(r.homeTeamId)}</Link></td>
                      <td>{gameTypeName(r.gameType)}</td>
                      <td>{roleName(r.role)}</td>
                      <td className="num">
                        {m(l.pay.fee)}
                        {l.pay.source === 'game' && <span className="block text-[11px] text-slate-500">set on the game</span>}
                        {l.pay.source === 'none' && <span className="block text-[11px] font-medium text-amber-700">no fee set</span>}
                      </td>
                      <td className="num">{l.pay.expenses ? m(l.pay.expenses) : '–'}</td>
                      <td className="num font-semibold">{off2 ? '–' : m(l.pay.total)}</td>
                      <td>
                        {l.state === 'off' ? <Badge>{r.status === 'postponed' ? 'Postponed' : 'Cancelled'}: doesn’t pay</Badge>
                          : l.state === 'coming' ? <Badge tone="blue">To come</Badge>
                            : r.paidAt ? (
                              <span className="text-xs">
                                <Badge tone="green">Paid</Badge>
                                <span className="mt-0.5 block text-slate-500">{formatStamp(r.paidAt, o.league.timezone)}{r.paidByName ? `, ${r.paidByName}` : ''}</span>
                              </span>
                            ) : <Badge tone="amber">Unpaid</Badge>}
                        {l.state === 'off' && r.paidAt && <span className="mt-0.5 block text-xs text-amber-700">Marked paid: take it back if it shouldn’t be.</span>}
                      </td>
                      <td className="whitespace-nowrap text-right">
                        {r.paidAt ? (
                          <form action={markGameUnpaid.bind(null, slug, r.gameId, off.id, here)}>
                            <SubmitButton size="xs" variant="ghost" icon={<Undo2 className="size-3.5" aria-hidden />} confirm={`Mark ${name}’s game of ${formatDay(r.date, 'short')} unpaid?`}>Mark unpaid</SubmitButton>
                          </form>
                        ) : (
                          <Link href={`${b}/officials/games/${r.gameId}?back=${encodeURIComponent(here)}`} className="text-xs font-semibold text-brand hover:underline">Fee and expenses</Link>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <CardBody>
            <Empty className="border-0" title="No games in these dates">Pick other dates to see {off.firstName}’s games and pay.</Empty>
          </CardBody>
        )}
      </Card>
    </>
  );
}
