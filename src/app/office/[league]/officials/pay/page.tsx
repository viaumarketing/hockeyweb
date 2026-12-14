// Officials' pay: for the dates picked, each official's games worked, fees, expenses, total, paid
// and unpaid; mark an official's unpaid games paid (or everyone's); the payroll CSV; and the
// league's fees by role and game type. League admins only.
import type { Metadata } from 'next';
import Link from 'next/link';
import { CheckCircle2, Download, Save, Wallet } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { OfficialFeeFields } from '@/components/office/OfficialFeeFields';
import { PayRangePicker } from '@/components/office/PayRange';
import { SectionTabs } from '@/components/people/SectionTabs';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { todayIn } from '@/lib/dates';
import { officeAdmin, qs } from '@/lib/office/context';
import { roleName } from '@/lib/office/crews';
import { leagueRoles, money, officialList, officiatingOf, payRows } from '@/lib/office/officials';
import { payRange, payReport, rangeLabel, rangeQuery } from '@/lib/people/official-pay';
import { markOfficialPaid, savePayFees } from '../actions';
import { officialsTabs } from '../tabs';

export const metadata: Metadata = { title: 'Officials’ pay' };

export default async function OfficialsPayPage({ params, searchParams }: PageProps<'/office/[league]/officials/pay'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const b = o.base;
  const today = todayIn(o.league.timezone);
  const range = payRange({ range: qs(sp.range), from: qs(sp.from), to: qs(sp.to) }, today);
  const officiating = officiatingOf(o.league);
  const [rows, offs, roles] = await Promise.all([
    payRows(o.league.id, range.from, range.to),
    officialList(o.league.id, o.league.timezone),
    leagueRoles(o.league.id, officiating),
  ]);
  const report = payReport(rows, officiating, today);
  const t = report.totals;
  const who = new Map(offs.map(x => [x.id, x]));
  const people = report.officials.filter(p => p.games > 0)
    .map(p => ({ ...p, off: who.get(p.officialId) }))
    .sort((a, c) => (a.off ? `${a.off.lastName} ${a.off.firstName}` : '').localeCompare(c.off ? `${c.off.lastName} ${c.off.firstName}` : ''));
  const m = (cents: number) => money(cents, officiating);
  const when = rangeLabel(range.from, range.to);
  const q = rangeQuery(range);
  const anyFee = Object.values(officiating.fees).some(f => f.regular != null || f.playoff != null || f.exhibition != null);

  return (
    <>
      <PageHeader
        title="Officials"
        subtitle="What the league owes its officials for the games they worked, and what it has paid. Cancelled and postponed games don’t pay."
        actions={t.games > 0 ? (
          <>
            <ButtonLink href={`${b}/officials/pay.csv?${q}`} variant="secondary" icon={<Download className="size-4" aria-hidden />} prefetch={false}>Payroll CSV</ButtonLink>
            <ButtonLink href={`${b}/officials/pay.csv?${q}&rows=games`} variant="ghost" icon={<Download className="size-4" aria-hidden />} prefetch={false}>Games CSV</ButtonLink>
          </>
        ) : undefined}
      />
      <SectionTabs tabs={officialsTabs(b, o.isAdmin)} active="pay" />

      <div className="mb-5"><PayRangePicker path={`${b}/officials/pay`} range={range} today={today} /></div>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Games worked" value={t.games} hint={when} />
        <Stat label="Total" value={m(t.total)} hint={`${m(t.fees)} fees · ${m(t.expenses)} expenses`} />
        <Stat label="Paid" value={m(t.paid)} hint={`${t.paidGames} game${t.paidGames === 1 ? '' : 's'}`} />
        <Stat label="Unpaid" value={m(t.unpaid)} hint={`${t.unpaidGames} game${t.unpaidGames === 1 ? '' : 's'}`} />
      </div>

      <div className="space-y-3">
        {!anyFee && (
          <Notice tone="warning" title="The league’s fees aren’t set">
            Games pay nothing until you set the fees below, or a fee on a game’s crew.
          </Notice>
        )}
        {anyFee && t.noFee > 0 && (
          <Notice tone="warning">
            {t.noFee} game{t.noFee === 1 ? ' has' : 's have'} no fee for the official’s role and game type. Set it in the fees below, or on the game.
          </Notice>
        )}
        {t.coming > 0 && (
          <Notice tone="info">{t.coming} assignment{t.coming === 1 ? ' is' : 's are'} still to come in these dates: they count once the game is played.</Notice>
        )}
      </div>

      <Card className="mt-6">
        <CardHeader
          title={when}
          subtitle={people.length ? `${people.length} official${people.length === 1 ? '' : 's'}` : undefined}
          action={t.unpaidGames > 0 ? (
            <form action={markOfficialPaid.bind(null, slug, 0, q)}>
              <SubmitButton size="sm" icon={<CheckCircle2 className="size-4" aria-hidden />} pendingText="Marking…"
                confirm={`Mark every unpaid game of ${when} paid? ${t.unpaidGames} game${t.unpaidGames === 1 ? '' : 's'}, ${m(t.unpaid)}.`}>
                Mark all paid
              </SubmitButton>
            </form>
          ) : undefined}
        />
        {people.length ? (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Official</th><th className="num">Games</th><th className="num">Fees</th><th className="num">Expenses</th><th className="num">Total</th>
                  <th className="num">Paid</th><th className="num">Unpaid</th><th><span className="sr-only">Mark paid</span></th>
                </tr>
              </thead>
              <tbody>
                {people.map(p => {
                  const name = p.off ? `${p.off.firstName} ${p.off.lastName}` : `Official ${p.officialId}`;
                  return (
                    <tr key={p.officialId}>
                      <td>
                        <Link href={`${b}/officials/pay/${p.officialId}?${q}`} className="font-semibold text-slate-900 hover:underline">
                          {p.off ? `${p.off.lastName}, ${p.off.firstName}` : name}
                        </Link>
                        {p.off && <span className="ml-2 text-xs text-slate-500">{roleName(p.off.role)}{p.off.number ? ` #${p.off.number}` : ''}</span>}
                      </td>
                      <td className="num">{p.games}</td>
                      <td className="num">{m(p.fees)}</td>
                      <td className="num">{m(p.expenses)}</td>
                      <td className="num font-semibold">{m(p.total)}</td>
                      <td className="num">{m(p.paid)}</td>
                      <td className="num">{p.unpaidGames ? <span className="font-semibold text-amber-800">{m(p.unpaid)}</span> : m(0)}</td>
                      <td className="text-right">
                        {p.unpaidGames > 0 ? (
                          <form action={markOfficialPaid.bind(null, slug, p.officialId, q)}>
                            <SubmitButton size="xs" variant="secondary" pendingText="Marking…"
                              confirm={`Mark ${name}’s ${p.unpaidGames} unpaid game${p.unpaidGames === 1 ? '' : 's'} of ${when} paid? ${m(p.unpaid)}.`}>
                              Mark paid
                            </SubmitButton>
                          </form>
                        ) : <span className="text-xs font-medium text-emerald-700">Paid</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td>Everyone</td><td className="num">{t.games}</td><td className="num">{m(t.fees)}</td><td className="num">{m(t.expenses)}</td>
                  <td className="num">{m(t.total)}</td><td className="num">{m(t.paid)}</td><td className="num">{m(t.unpaid)}</td><td />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <CardBody>
            <Empty className="border-0" icon={<Wallet />} title="No games worked in these dates">
              Officials’ games show here once they’re played. Pick other dates, or give games their crews on Assign crews.
            </Empty>
          </CardBody>
        )}
      </Card>

      <Card className="mt-6">
        <div id="fees" className="scroll-mt-24" />
        <CardHeader title="Fees" subtitle="What a game pays each official, by role and game type. A playoff or exhibition fee left empty is the regular season’s. A fee set on a game’s crew comes first." />
        <CardBody>
          <ActionForm action={savePayFees.bind(null, slug)} className="space-y-4">
            <input type="hidden" name="q" value={q} />
            <OfficialFeeFields roles={roles} value={officiating} />
            <SubmitButton icon={<Save className="size-4" aria-hidden />}>Save fees</SubmitButton>
          </ActionForm>
          <p className="mt-4 text-xs text-slate-500">Changing the fees changes what unpaid games pay. Games already marked paid keep what they paid.</p>
        </CardBody>
      </Card>
      <p className="mt-4 text-sm text-slate-500">
        Mileage, meals and other expenses are set for each official on a game’s crew: open an official above, or use “Fees and expenses” on <Link href={`${b}/officials/assign`} className="link">Assign crews</Link>.
      </p>
    </>
  );
}
