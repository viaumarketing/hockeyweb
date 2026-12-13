import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Ban, CheckCircle2, Clock, Plus, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Label, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { invalidateLeague } from '@/lib/cache';
import { formatStamp, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { idOf, runsTeam, teamsOffice } from '@/lib/people/context';
import { bornText, CLAIM_STATUS, OPEN_WAIVER, WAIVER_STATUS, WAIVER_TONE } from '@/lib/people/movement-text';
import { CLAIM_ORDERS, whenText, yearsOld } from '@/lib/people/waiver-rule';
import { claimOrder, getWaiver, leagueRule, settleWaivers } from '@/lib/people/waivers';
import { cancelWaiver, claimWaiver, decideClaim, endWaiverNow, withdrawClaim } from '../../actions';

export async function generateMetadata({ params }: PageProps<'/office/[league]/movement/waivers/[id]'>): Promise<Metadata> {
  return { title: `Waivers ${(await params).id}` };
}

const CLAIM_TONE = { pending: 'amber', approved: 'green', rejected: 'red', withdrawn: 'neutral', closed: 'neutral' } as const;

export default async function WaiverPage({ params }: PageProps<'/office/[league]/movement/waivers/[id]'>) {
  const p = await params;
  const o = await teamsOffice(p.league);
  const { league } = o;
  if ((await settleWaivers(league.id)).length) invalidateLeague(league.id);
  const id = idOf(p.id);
  const w = id ? await getWaiver(league.id, id) : null;
  if (!w) notFound();
  const [teams, rule] = await Promise.all([leagueTeams(league.id), leagueRule(league)]);
  const order = await claimOrder(league, rule, w);
  const full = (tid: number | null | undefined) => { const t = tid ? teams.get(tid) : null; return t ? `${t.city} ${t.name}`.trim() : 'A team since deleted'; };
  const tz = league.timezone;
  const slug = league.slug;
  const isOpen = OPEN_WAIVER.includes(w.status);
  const closed = w.clearsAt.getTime() <= Date.now();
  const decided = w.claims.filter(c => c.status !== 'pending');
  const claimed = new Set(w.claims.filter(c => c.status === 'pending' || c.status === 'rejected').map(c => c.teamId));
  const canClaim = [...teams.values()].filter(t => t.active && t.id !== w.teamId && !claimed.has(t.id) && runsTeam(o, t.id));
  const base = `${o.base}/movement`;
  const today = todayIn(tz);

  return (
    <>
      <PageHeader
        eyebrow="Waivers"
        title={w.name}
        crumbs={[{ href: base, label: 'Trades, waivers & lists' }, { href: `${base}/waivers`, label: 'Waivers' }, { label: w.name }]}
        subtitle={`Released by the ${full(w.teamId)}${w.listName ? ` from their ${w.listName}` : ''}.`}
        actions={<Badge tone={WAIVER_TONE[w.status]} className="text-sm">{WAIVER_STATUS[w.status]}</Badge>}
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {w.status === 'on' && (
            <Notice tone="info" title={`Claims close ${whenText(w.clearsAt, tz)}`}>
              Any other team may claim {w.name} until then. The league decides the claims when they close: {CLAIM_ORDERS[rule.order].toLowerCase()}.
            </Notice>
          )}
          {w.status === 'decide' && (
            <Notice tone="warning" title="Claims are closed: decide them">
              Approve the first claim you accept: {w.name}’s rights go to that team, and the other claims close. Turning every claim down releases the player.
            </Notice>
          )}
          {w.status === 'claimed' && w.won && <Notice tone="success" title={`Claimed by the ${full(w.won.teamId)}`}>{w.endedAt ? formatStamp(w.endedAt, tz) : ''}{w.endedByName ? `, decided by ${w.endedByName}` : ''}.</Notice>}
          {w.status === 'cleared' && <Notice tone="info" title="Released">Nobody’s claim was approved, so {w.name} is released{w.endedAt ? ` (${formatStamp(w.endedAt, tz)})` : ''}.</Notice>}
          {w.status === 'cancelled' && <Notice tone="warning" title="Waivers cancelled">{w.note || `${w.name} went back on the list.`}</Notice>}

          <Card>
            <CardHeader title="Claims" subtitle={isOpen && order.length > 1 ? 'Waiting claims are shown in the order the league decides them.' : undefined} />
            {order.length === 0 && decided.length === 0 ? (
              <Empty className="py-10" icon={<Clock />} title="No claims yet">{isOpen ? (o.isAdmin ? 'Record a claim a team sends to the league.' : 'Claim the player for your team with the form beside this list.') : 'Nobody claimed the player.'}</Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {order.map(c => (
                  <li key={c.id} className="px-4 py-3 sm:px-5">
                    <div className="flex flex-wrap items-start gap-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-sm font-bold text-brand">{c.place}</span>
                      <div className="min-w-0 flex-1">
                        <p className="font-semibold text-slate-900">{full(c.teamId)}</p>
                        <p className="text-xs text-slate-500">
                          {rule.order === 'standings' ? (c.rank ? `${c.rank}${['st', 'nd', 'rd'][c.rank - 1] ?? 'th'} in the standings · ` : 'Not in the standings · ') : ''}
                          Claimed {formatStamp(c.createdAt, tz)}{c.createdByName ? ` (${c.createdByName})` : ''}
                        </p>
                        {c.note && <p className="mt-1 text-sm text-slate-700">“{c.note}”</p>}
                      </div>
                      {runsTeam(o, c.teamId) && (
                        <form action={withdrawClaim.bind(null, slug, w.id, c.id)}>
                          <SubmitButton size="xs" variant="ghost" confirm={`Withdraw the ${full(c.teamId)}’ claim?`}>Withdraw</SubmitButton>
                        </form>
                      )}
                    </div>
                    {w.status === 'decide' && o.isAdmin && (
                      <div className="mt-3 grid gap-2 sm:pl-10">
                        <form action={decideClaim.bind(null, slug, w.id, c.id, true)} className="flex flex-wrap items-center gap-2">
                          <Input name="leagueNote" aria-label="Note (optional)" placeholder="Note (optional)" maxLength={500} className="!h-9 min-w-0 flex-1 basis-48" />
                          <SubmitButton size="sm" icon={<CheckCircle2 className="size-3.5" />} confirm={`Award ${w.name} to the ${full(c.teamId)}?`}>Award</SubmitButton>
                          <SubmitButton size="sm" variant="ghost" formAction={decideClaim.bind(null, slug, w.id, c.id, false)} icon={<XCircle className="size-3.5" />} confirm={`Turn down the ${full(c.teamId)}’ claim?`}>Turn down</SubmitButton>
                        </form>
                      </div>
                    )}
                  </li>
                ))}
                {decided.map(c => (
                  <li key={c.id} className="flex flex-wrap items-start gap-3 px-4 py-3 sm:px-5">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-slate-800">{full(c.teamId)}</p>
                      <p className="text-xs text-slate-500">Claimed {formatStamp(c.createdAt, tz)}{c.decidedAt ? ` · decided ${formatStamp(c.decidedAt, tz)}` : ''}{c.decidedByName ? ` (${c.decidedByName})` : ''}</p>
                      {c.leagueNote && <p className="mt-1 text-sm text-slate-700">The league: “{c.leagueNote}”</p>}
                    </div>
                    <Badge tone={CLAIM_TONE[c.status as keyof typeof CLAIM_TONE] ?? 'neutral'}>{CLAIM_STATUS[c.status] ?? c.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {w.status === 'on' && !closed && (
            <Card>
              <CardHeader title={o.isAdmin ? 'Record a claim' : 'Claim the player'} subtitle={o.isAdmin ? undefined : 'The league decides the claims when they close, in waiver order.'} />
              <CardBody>
                {canClaim.length === 0 ? (
                  <p className="text-sm text-slate-600">{o.isAdmin ? `Every other team has claimed ${w.name} already.` : o.teamIds.includes(w.teamId) ? 'Your team released this player.' : 'Your team has claimed the player already.'}</p>
                ) : (
                  <form action={claimWaiver.bind(null, slug, w.id)} className="grid gap-3">
                    <div>
                      <Label htmlFor="claimTeam">Team</Label>
                      <Select id="claimTeam" name="teamId" required defaultValue="">
                        <option value="" disabled>Pick the team…</option>
                        {canClaim.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor="claimNote">Note (optional)</Label>
                      <Input id="claimNote" name="note" maxLength={500} />
                    </div>
                    <SubmitButton icon={<Plus className="size-4" />}>{o.isAdmin ? 'Record the claim' : 'Claim the player'}</SubmitButton>
                  </form>
                )}
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="The player" />
            <CardBody>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-slate-500">Position</dt><dd className="text-slate-900">{w.position || '—'}</dd>
                <dt className="text-slate-500">Born</dt><dd className="text-slate-900">{w.birthdate ? `${bornText(w.birthdate)} (age ${yearsOld(w.birthdate, today)})` : '—'}</dd>
                <dt className="text-slate-500">Hometown</dt><dd className="text-slate-900">{w.hometown || '—'}</dd>
                <dt className="text-slate-500">Why waivers</dt><dd className="text-slate-900">{w.reason || '—'}</dd>
                <dt className="text-slate-500">Put on</dt><dd className="text-slate-900">{formatStamp(w.placedAt, tz)}{w.placedByName ? ` by ${w.placedByName}` : ''}</dd>
                <dt className="text-slate-500">Claims close</dt><dd className="text-slate-900">{whenText(w.clearsAt, tz)}</dd>
              </dl>
            </CardBody>
          </Card>

          {isOpen && o.isAdmin && (
            <Card>
              <CardHeader title="Change the waivers" />
              <CardBody className="grid gap-4">
                {w.status === 'on' && (
                  <form action={endWaiverNow.bind(null, slug, w.id)}>
                    <SubmitButton variant="secondary" size="sm" icon={<Clock className="size-3.5" />} confirm="Close the claims now? With no claim, the player is released at once.">Close the claims now</SubmitButton>
                    <p className="mt-1.5 text-xs text-slate-500">When every team agreed to shorten the waivers.</p>
                  </form>
                )}
                <form action={cancelWaiver.bind(null, slug, w.id)} className="grid gap-2 border-t border-slate-100 pt-4">
                  <Label htmlFor="cancelNote">Cancel the waivers (a mistake)</Label>
                  <Input id="cancelNote" name="note" maxLength={500} placeholder="Why (optional)" />
                  <div>
                    <SubmitButton variant="danger" size="sm" icon={<Ban className="size-3.5" />} confirm={`Cancel the waivers? ${w.name} goes back on the ${full(w.teamId)} list and the claims close.`}>Cancel the waivers</SubmitButton>
                  </div>
                </form>
              </CardBody>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
