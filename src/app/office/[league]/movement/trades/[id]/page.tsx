import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Ban, CheckCircle2, Undo2, XCircle } from 'lucide-react';
import { TradeSides, tradeTitle } from '@/components/people/TradeCard';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Label, Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatStamp, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { idOf, runsTeam, teamsOffice } from '@/lib/people/context';
import { ANSWER_TEXT, TRADE_STATUS, TRADE_TONE } from '@/lib/people/movement-text';
import { getTrade, readExecuted, seesTrade } from '@/lib/people/trades';
import { answerTrade, approveTrade, rejectTrade, undoTrade, withdrawTrade } from '../../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/movement/trades/[id]'>): Promise<Metadata> {
  return { title: `Trade ${(await params).id}` };
}

export default async function TradePage({ params }: PageProps<'/office/[league]/movement/trades/[id]'>) {
  const p = await params;
  const o = await teamsOffice(p.league);
  const id = idOf(p.id);
  const t = id ? await getTrade(o.league.id, id) : null;
  if (!t || !seesTrade(o, t)) notFound();
  const teams = await leagueTeams(o.league.id);
  const teamIds = t.teams.map(x => x.teamId);
  const full = (tid: number) => { const x = teams.get(tid); return x ? `${x.city} ${x.name}`.trim() : 'A team since deleted'; };
  const open = t.status === 'pending' || t.status === 'league';
  const done = readExecuted(t.executed);
  const tz = o.league.timezone;
  const slug = o.league.slug;
  const base = `${o.base}/movement`;
  // the sides this person answers: every team for the league, their own for a team manager
  const answers = t.teams.filter(x => runsTeam(o, x.teamId));
  const proposer = !o.isAdmin && !!t.proposedByTeamId && runsTeam(o, t.proposedByTeamId);

  return (
    <>
      <PageHeader
        eyebrow={`Trade #${t.id}`}
        title={tradeTitle(teamIds, teams)}
        crumbs={[{ href: base, label: 'Trades, waivers & lists' }, { href: `${base}/trades`, label: 'Trades' }, { label: `Trade #${t.id}` }]}
        actions={<Badge tone={TRADE_TONE[t.status]} className="text-sm">{TRADE_STATUS[t.status]}</Badge>}
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {t.status === 'approved' && (
            <Notice tone="success" title={`Approved${t.effectiveDate ? `, effective ${formatDay(t.effectiveDate, 'long')}` : ''}`}>
              {t.decidedByName ? `By ${t.decidedByName}` : 'Approved'}{t.decidedAt ? `, ${formatStamp(t.decidedAt, tz)}` : ''}.
              {done ? ' The players joined their new rosters; picks and rights changed hands.' : ''}
            </Notice>
          )}
          {(t.status === 'rejected' || t.status === 'cancelled') && (
            <Notice tone="warning" title={TRADE_STATUS[t.status]}>
              {t.leagueNote || (t.status === 'cancelled' ? 'The trade was withdrawn.' : 'The trade was turned down.')}
              {t.decidedAt ? ` (${t.decidedByName ? `${t.decidedByName}, ` : ''}${formatStamp(t.decidedAt, tz)})` : ''}
            </Notice>
          )}
          <Card>
            <CardHeader title="The trade" subtitle={t.status === 'pending' ? 'Each team’s answer shows beside its name.' : undefined} />
            <CardBody>
              <TradeSides teamIds={teamIds} items={t.items} teams={teams} answers={t.status === 'pending' ? new Map(t.teams.map(x => [x.teamId, x.status])) : undefined} />
            </CardBody>
          </Card>
          {(t.notes || (t.leagueNote && t.status === 'approved')) && (
            <Card>
              <CardHeader title="Notes" />
              <CardBody className="grid gap-3 text-sm text-slate-700">
                {t.notes && <p className="whitespace-pre-line">{t.notes}</p>}
                {t.leagueNote && t.status === 'approved' && <p className="whitespace-pre-line"><span className="font-semibold">The league: </span>{t.leagueNote}</p>}
              </CardBody>
            </Card>
          )}
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {t.status === 'pending' && answers.some(x => x.status === 'pending') && (
            <Card>
              <CardHeader
                title={o.isAdmin ? 'The teams’ answers' : 'Your answer'}
                subtitle={o.isAdmin ? 'Record what a team told the league. Once every team accepts, the trade waits for the league.' : 'Once every team accepts, the trade goes to the league for approval.'}
              />
              <ul className="divide-y divide-slate-100">
                {answers.map(x => (
                  <li key={x.teamId} className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
                    <div className="min-w-40 flex-1">
                      <p className="font-medium text-slate-900">{full(x.teamId)}</p>
                      <p className="text-xs text-slate-500">{ANSWER_TEXT[x.status]}{x.decidedAt ? ` · ${x.decidedByName ? `${x.decidedByName}, ` : ''}${formatStamp(x.decidedAt, tz)}` : ''}</p>
                    </div>
                    {x.status === 'pending' && (
                      <div className="flex shrink-0 gap-2">
                        <form action={answerTrade.bind(null, slug, t.id, x.teamId, true)}>
                          <SubmitButton size="sm" variant="secondary" icon={<CheckCircle2 className="size-3.5" />}>{o.isAdmin ? 'Accepted' : 'Accept'}</SubmitButton>
                        </form>
                        <form action={answerTrade.bind(null, slug, t.id, x.teamId, false)}>
                          <SubmitButton size="sm" variant="ghost" icon={<XCircle className="size-3.5" />}
                            confirm={o.isAdmin ? `Record that the ${full(x.teamId)} turned the trade down? That ends it.` : 'Turn the trade down? That ends it.'}>{o.isAdmin ? 'Turned down' : 'Turn down'}</SubmitButton>
                        </form>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {open && !o.isAdmin && (
            <Card>
              <CardHeader title="What happens next" />
              <CardBody className="grid gap-3 text-sm text-slate-700">
                <p>{t.status === 'league' ? 'Every team accepted: the league approves the trade or turns it down.' : 'The trade waits for every team’s answer, then for the league’s approval.'}</p>
                {proposer && (
                  <form action={withdrawTrade.bind(null, slug, t.id)}>
                    <SubmitButton variant="ghost" size="sm" icon={<Ban className="size-3.5" />} confirm="Withdraw this trade? The other teams can’t accept it any more.">Withdraw the trade</SubmitButton>
                  </form>
                )}
              </CardBody>
            </Card>
          )}

          {open && o.isAdmin && (
            <Card>
              <CardHeader title="The league’s decision" subtitle={t.status === 'pending' ? 'Approving now records every team’s agreement.' : 'Every team accepted.'} />
              <CardBody className="grid gap-5">
                <form action={approveTrade.bind(null, slug, t.id)} className="grid gap-3">
                  <div>
                    <Label htmlFor="effectiveDate">Effective</Label>
                    <Input id="effectiveDate" type="date" name="effectiveDate" defaultValue={todayIn(tz)} required />
                    <p className="mt-1 text-xs text-slate-500">The day the players join their new teams.</p>
                  </div>
                  <div>
                    <Label htmlFor="approveNote">Note (optional)</Label>
                    <Textarea id="approveNote" name="leagueNote" rows={2} maxLength={500} className="min-h-0" />
                  </div>
                  <SubmitButton icon={<CheckCircle2 className="size-4" />} pendingText="Moving the players…">Approve the trade</SubmitButton>
                </form>
                <details className="rounded-lg border border-slate-200 p-3">
                  <summary className="cursor-pointer text-sm font-medium text-slate-700">Turn it down or withdraw it…</summary>
                  <form action={rejectTrade.bind(null, slug, t.id)} className="mt-3 grid gap-2">
                    <Label htmlFor="rejectNote">Why (the teams see this)</Label>
                    <Textarea id="rejectNote" name="leagueNote" rows={2} maxLength={500} className="min-h-0" placeholder="Not approved by the league" />
                    <SubmitButton variant="danger" size="sm" icon={<XCircle className="size-3.5" />} confirm="Turn this trade down?">Turn it down</SubmitButton>
                  </form>
                  <form action={withdrawTrade.bind(null, slug, t.id)} className="mt-3 border-t border-slate-100 pt-3">
                    <SubmitButton variant="ghost" size="sm" icon={<Ban className="size-3.5" />} confirm="Withdraw this trade? It stays in the list as withdrawn.">Withdraw it (entered by mistake)</SubmitButton>
                  </form>
                </details>
              </CardBody>
            </Card>
          )}

          {t.status === 'approved' && o.isAdmin && (
            <Card>
              <CardHeader title="Undo" subtitle="Puts every player, pick and right back where it was, and removes the trade’s roster moves. Possible while nothing in the trade has moved since." />
              <CardBody>
                {done ? (
                  <form action={undoTrade.bind(null, slug, t.id)}>
                    <SubmitButton variant="danger" size="sm" icon={<Undo2 className="size-3.5" />} confirm="Undo this trade? Everyone goes back to their old team, and the trade waits for the league again.">Undo the trade</SubmitButton>
                  </form>
                ) : (
                  <p className="text-sm text-slate-600">This trade was recorded before the league could undo trades, so fix the rosters by hand if needed.</p>
                )}
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="On file" />
            <CardBody className="grid gap-1.5 text-sm text-slate-700">
              <p>Recorded {formatStamp(t.createdAt, tz)}{t.createdByName ? ` by ${t.createdByName}` : ''}.</p>
              {t.teams.filter(x => x.decidedAt).map(x => (
                <p key={x.teamId}>{full(x.teamId)}: {ANSWER_TEXT[x.status].toLowerCase()}, {formatStamp(x.decidedAt!, tz)}{x.decidedByName ? ` (${x.decidedByName})` : ''}.</p>
              ))}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
