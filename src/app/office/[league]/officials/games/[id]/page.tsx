// What one game pays each official on its crew: a fee other than the league's (empty: the league's
// fee for the role and game type) and expenses (mileage, meals). An official already paid keeps what
// they were paid until the payment is taken back on the Pay tab. League admins only.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Users } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { TextField } from '@/components/office/fields';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatStamp, formatTime, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeAdmin, qs, toId } from '@/lib/office/context';
import { roleName } from '@/lib/office/crews';
import { leagueGame } from '@/lib/office/games';
import { crewsFor, money, officiatingOf } from '@/lib/office/officials';
import { amountCell, gameTypeName, leagueFee, payFor, payState } from '@/lib/people/official-pay';
import { saveGamePay } from '../../actions';

export const metadata: Metadata = { title: 'Crew fees and expenses' };

export default async function GamePayPage({ params, searchParams }: PageProps<'/office/[league]/officials/games/[id]'>) {
  const { league: slug, id } = await params;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const g = await leagueGame(o.league.id, toId(id));
  if (!g) notFound();
  const b = o.base;
  const [crew, tm] = await Promise.all([crewsFor([g.id]), leagueTeams(o.league.id)]);
  const officiating = officiatingOf(o.league);
  const m = (cents: number) => money(cents, officiating);
  const label = `${tm.get(g.awayTeamId)?.abbr ?? '?'} at ${tm.get(g.homeTeamId)?.abbr ?? '?'}`;
  const typedBack = qs(sp.back) ?? '';
  const back = typedBack.startsWith(`${b}/officials/`) && !/[\r\n]/.test(typedBack) ? typedBack : null;
  const assign = `${b}/officials/assign?from=${g.date}#game-${g.id}`;
  const state = payState(g, todayIn(o.league.timezone));
  const open = crew.filter(c => !c.paidAt);

  return (
    <>
      <PageHeader
        eyebrow="Fees and expenses"
        title={label}
        subtitle={`${formatDay(g.date, 'long')}, ${formatTime(g.time)} · ${gameTypeName(g.gameType)}`}
        crumbs={[{ href: `${b}/officials`, label: 'Officials' }, { href: assign, label: 'Assign crews' }, { label }]}
        actions={
          <div className="flex flex-wrap items-center gap-3 text-sm font-semibold">
            {back && <Link href={back} className="text-brand hover:underline">Back</Link>}
            <Link href={`${b}/games/${g.id}`} className="text-brand hover:underline">Game page</Link>
          </div>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          {state === 'off' && (
            <Notice tone="warning" title={g.status === 'postponed' ? 'This game is postponed' : 'This game is cancelled'}>
              Its crew isn’t paid for it. What you set here counts if the game is played after all.
            </Notice>
          )}
          <Card>
            <CardHeader title="The crew" subtitle={crew.length ? 'Leave a fee empty to pay the league’s fee for the role.' : undefined} />
            {crew.length ? (
              <ActionForm action={saveGamePay.bind(null, slug, g.id)} className="p-5">
                {back && <input type="hidden" name="back" value={back} />}
                <ul className="divide-y divide-slate-100">
                  {crew.map(c => {
                    const name = `${c.firstName} ${c.lastName}`;
                    const standard = leagueFee(officiating, c.role, g.gameType);
                    const pay = payFor({ role: c.role, gameType: g.gameType, fee: c.fee, expenses: c.expenses }, officiating);
                    return (
                      <li key={c.officialId} className="py-4 first:pt-0 last:pb-0">
                        <fieldset>
                          <legend className="flex flex-wrap items-baseline gap-x-2 text-sm">
                            <Link href={`${b}/officials/${c.officialId}`} className="font-semibold text-slate-900 hover:underline">{name}</Link>
                            <span className="text-slate-500">{roleName(c.role)}{c.number ? ` · #${c.number}` : ''}</span>
                            {c.paidAt && <Badge tone="green">Paid</Badge>}
                          </legend>
                          {c.paidAt ? (
                            <p className="mt-2 text-sm text-slate-600">
                              Paid {m(pay.total)} ({m(pay.fee)} fee{pay.expenses ? `, ${m(pay.expenses)} expenses` : ''}) on {formatStamp(c.paidAt, o.league.timezone)}.{' '}
                              To change it, <Link href={`${b}/officials/pay/${c.officialId}?range=custom&from=${g.date}&to=${g.date}`} className="font-semibold text-brand hover:underline">mark it unpaid</Link> first.
                            </p>
                          ) : (
                            <div className="mt-2 grid gap-3 sm:grid-cols-2">
                              <TextField
                                name={`fee_${c.officialId}`}
                                label="Fee"
                                inputMode="decimal"
                                autoComplete="off"
                                defaultValue={c.fee != null ? amountCell(c.fee) : ''}
                                placeholder={standard != null ? amountCell(standard) : '0.00'}
                                hint={standard != null ? `League’s fee: ${m(standard)}` : 'No league fee for this role yet.'}
                              />
                              <TextField
                                name={`expenses_${c.officialId}`}
                                label="Expenses"
                                inputMode="decimal"
                                autoComplete="off"
                                defaultValue={c.expenses != null ? amountCell(c.expenses) : ''}
                                placeholder="0.00"
                                hint="Mileage, meals."
                              />
                            </div>
                          )}
                        </fieldset>
                      </li>
                    );
                  })}
                </ul>
                {open.length > 0 && (
                  <div className="flex justify-end border-t border-slate-100 pt-4">
                    <SubmitButton pendingText="Saving…">Save pay</SubmitButton>
                  </div>
                )}
              </ActionForm>
            ) : (
              <CardBody>
                <Empty className="border-0" icon={<Users />} title="No crew on this game yet"
                  action={<ButtonLink href={assign} size="sm" variant="secondary">Assign the crew</ButtonLink>}>
                  Assign its officials first, then set what the game pays them.
                </Empty>
              </CardBody>
            )}
          </Card>
        </div>
        <aside className="space-y-4">
          <Card>
            <CardHeader title="How pay works" />
            <CardBody className="space-y-2 text-sm text-slate-600">
              <p>Each official gets the league’s fee for their role and the game type, unless you set another fee here.</p>
              <p>Expenses are added to the fee.</p>
              <p>Cancelled and postponed games don’t pay.</p>
              <p><Link href={`${b}/officials/pay#fees`} className="font-semibold text-brand hover:underline">Change the league’s fees</Link></p>
            </CardBody>
          </Card>
        </aside>
      </div>
    </>
  );
}
