// One registration in the office: the player, the answers, the signed waivers and the payment, and
// the decisions: approve (and put on a team), the waiting list, decline, cancel, refund. The office's
// note stays private.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Ban, Clock, ExternalLink, ReceiptText, RotateCcw, Save, XCircle } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Checkbox, Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { shortDate } from '@/lib/commerce/pricing';
import { stripeReceiptUrl } from '@/lib/commerce/stripe-sync';
import { ageOn, formatDay, formatStamp } from '@/lib/dates';
import { POSITIONS } from '@/lib/hockey/format';
import { leagueTeams } from '@/lib/hockey/queries';
import { formatMoney } from '@/lib/money';
import { adminOffice, idOf } from '@/lib/people/context';
import { formSeason } from '@/lib/registration/forms';
import { officeFormPath } from '@/lib/registration/paths';
import { playerCandidates } from '@/lib/registration/placement';
import { ALLOWED, answerText, formAgeDay, paymentDue, statusLabel, statusTone, type SignupStatus } from '@/lib/registration/rules';
import { officeSignup, signupExtras } from '@/lib/registration/signups';
import { teamName } from '@/lib/text';
import { approveAction, signupAction } from '../../actions';
import { ApproveForm } from '../../ApproveForm';

export const metadata: Metadata = { title: 'Registration' };

const can = (what: keyof typeof ALLOWED, status: string) => ALLOWED[what].includes(status as SignupStatus);

function Op({ action, op, children }: { action: (fd: FormData) => Promise<void>; op: string; children: ReactNode }) {
  return (
    <form action={action} className="space-y-2.5">
      <input type="hidden" name="op" value={op} />
      {children}
    </form>
  );
}

export default async function SignupOffice({ params }: PageProps<'/office/[league]/registration/[id]/[signupId]'>) {
  const { league, id, signupId } = await params;
  const o = await adminOffice(league);
  const formId = idOf(id);
  const found = formId ? await officeSignup(o.league.id, formId, idOf(signupId)) : null;
  if (!found) notFound();
  const { r, form } = found;
  const tz = o.league.timezone;
  const season = await formSeason(o.league.id, form);
  const [extras, teams, candidates] = await Promise.all([
    signupExtras(r),
    leagueTeams(o.league.id),
    playerCandidates(o.league.id, r, season?.id ?? null),
  ]);
  const receipts = await Promise.all(extras.payments.map(p => (p.stripeRef ? stripeReceiptUrl(p.stripeRef) : Promise.resolve(null))));
  const day = formAgeDay(form, season, tz);
  const age = r.birthdate ? ageOn(r.birthdate, day) : null;
  const placedTeam = r.teamId ? teams.get(r.teamId) ?? null : null;
  const paid = extras.payments.filter(p => p.kind === 'charge').reduce((s, p) => s + p.amount, 0);
  const refunded = extras.payments.filter(p => p.kind === 'refund').reduce((s, p) => s + p.amount, 0);
  const canRefund = !!r.paidAt && !!extras.purchase && extras.purchase.status === 'active' && paid - refunded > 0;
  const act = signupAction.bind(null, o.league.slug, form.id, r.id);
  const name = `${r.firstName} ${r.lastName}`;
  const due = paymentDue(r);
  const asked = form.questions.filter(q => !(q.id === 'birthdate' && !q.custom) && !(q.id === 'position' && !q.custom));
  const teamChoices = [...teams.values()].filter(t => t.active || t.id === form.teamId).map(t => ({ id: t.id, label: teamName(t) }));

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/registration`, label: 'Registration' }, { href: officeFormPath(o.league.slug, form.id), label: form.title }, { label: name }]}
        eyebrow={<span className="flex flex-wrap items-center gap-2"><Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge>{due && <Badge tone="amber">Payment due</Badge>}{r.paidAt && <Badge tone="green">Paid</Badge>}</span>}
        title={name}
        subtitle={`Sent ${formatStamp(r.createdAt, tz)} by ${r.email}`}
      />

      {r.status === 'pending_payment' && (
        <Notice tone="info" className="mb-6" title="Not paid yet">
          The registration goes to you for review once the fee is paid. {r.firstName}’s spot is held for half an hour while paying; after that, nothing is held.
        </Notice>
      )}
      {due && (
        <Notice tone="warning" className="mb-6" title="Approved: waiting for the fee">
          {r.email} got an email with a link to pay {formatMoney(r.amount, r.currency)}. The registration is complete once it’s paid.
        </Notice>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Player" />
            <dl className="grid gap-4 p-5 sm:grid-cols-2">
              <Fact label="Name">{name}</Fact>
              <Fact label="Birthdate">{r.birthdate ? `${formatDay(r.birthdate, 'medium')}${age != null ? ` (${age} on ${formatDay(day, 'medium')})` : ''}` : '—'}</Fact>
              <Fact label="Position">{r.position ? POSITIONS[r.position] ?? r.position : '—'}</Fact>
              <Fact label="Account">{extras.account ? `${extras.account.name ? `${extras.account.name} · ` : ''}${extras.account.email}` : r.email}</Fact>
              {placedTeam && <Fact label="Team">{teamName(placedTeam)}</Fact>}
              {r.playerId && <Fact label="Player profile"><Link href={`${o.base}/players/${r.playerId}`} className="font-medium text-brand hover:underline">Open the profile</Link></Fact>}
              {r.reviewedAt && <Fact label="Last decision">{`${statusLabel(r.status)}, ${formatStamp(r.reviewedAt, tz)}${extras.reviewer ? ` by ${extras.reviewer}` : r.status === 'approved' && form.autoApprove ? ' (by itself)' : ''}`}</Fact>}
            </dl>
          </Card>

          <Card>
            <CardHeader title="Answers" />
            {asked.length ? (
              <dl className="grid gap-4 p-5 sm:grid-cols-2">
                {asked.map(q => {
                  const a = answerText(q, r);
                  return (
                    <Fact key={q.id} label={q.label} className={q.type === 'textarea' || q.id === 'guardian' ? 'sm:col-span-2' : undefined}>
                      {a ? <span className="whitespace-pre-line">{a}</span> : <span className="text-slate-400">No answer</span>}
                    </Fact>
                  );
                })}
              </dl>
            ) : <p className="px-5 py-5 text-sm text-slate-500">The form asks nothing else.</p>}
          </Card>

          <Card>
            <CardHeader title="Waivers" />
            {form.waivers.length ? (
              <ul className="divide-y divide-slate-100">
                {form.waivers.map(w => {
                  const s = r.waivers.find(x => x.id === w.id);
                  return (
                    <li key={w.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3 text-sm">
                      <span className="font-medium text-slate-900">{w.title}</span>
                      {s ? <span className="text-slate-600">Signed “{s.signedName}”, {formatStamp(new Date(s.acceptedAt), tz)}</span>
                        : <span className="text-slate-400">Not signed{w.required === false ? ' (optional)' : ''}</span>}
                    </li>
                  );
                })}
              </ul>
            ) : <p className="px-5 py-5 text-sm text-slate-500">The form has no waivers.</p>}
          </Card>

          <Card>
            <CardHeader title="Payment" subtitle={r.amount > 0 ? `Fee: ${formatMoney(r.amount, r.currency)}` : 'A free registration.'}
              action={extras.purchase ? <Link href={`${o.base}/store/sales/${extras.purchase.id}`} className="text-sm font-semibold text-brand hover:underline">The sale</Link> : undefined} />
            {extras.payments.length ? (
              <div className="relative overflow-x-auto">
                <table className="data-table w-full text-sm">
                  <thead><tr><th>Date</th><th>What</th><th className="num">Amount</th><th><span className="sr-only">Receipt</span></th></tr></thead>
                  <tbody>
                    {extras.payments.map((p, i) => (
                      <tr key={p.id}>
                        <td className="whitespace-nowrap">{shortDate(p.occurredAt, tz)}</td>
                        <td>{p.kind === 'refund' ? 'Refund' : 'Payment'}{extras.purchase?.source === 'demo' ? ' (demo checkout)' : ''}</td>
                        <td className={`num whitespace-nowrap ${p.kind === 'refund' ? 'text-red-700' : ''}`}>{p.kind === 'refund' ? '−' : ''}{formatMoney(p.amount, p.currency)}</td>
                        <td className="whitespace-nowrap text-right">
                          {receipts[i] && <a href={receipts[i]!} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-brand hover:underline"><ReceiptText className="size-3.5" aria-hidden />Receipt</a>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 py-5 text-sm text-slate-500">
                {r.amount === 0 ? 'Nothing to pay.' : r.status === 'waitlist' ? 'Nothing paid: people on the waiting list pay once approved.' : 'Nothing paid yet.'}
              </p>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          {can('approve', r.status) && (
            <Card>
              <CardHeader title={r.status === 'approved' ? 'Put on a team' : 'Approve'} />
              <CardBody>
                <ApproveForm
                  action={approveAction.bind(null, o.league.slug, form.id, r.id)}
                  teams={teamChoices}
                  defaultTeamId={r.teamId ?? form.teamId}
                  candidates={candidates.list.map(c => ({ id: c.id, label: `${c.firstName} ${c.lastName}${c.birthdate ? `, born ${c.birthdate}` : ''}${c.team ? ` · ${c.team}` : ''}` }))}
                  match={candidates.match?.id ?? null}
                  approved={r.status === 'approved'}
                  note={r.status !== 'approved' && r.amount > 0 && !r.paidAt ? `${r.firstName} gets an email with a link to pay the ${formatMoney(r.amount, r.currency)} fee.` : null}
                />
              </CardBody>
            </Card>
          )}

          {(can('waitlist', r.status) || can('decline', r.status) || can('cancel', r.status)) && (
            <Card>
              <CardHeader title="Other decisions" />
              <CardBody className="space-y-5 text-sm">
                {can('waitlist', r.status) && (
                  <Op action={act} op="waitlist">
                    <p className="text-slate-600">Keep {r.firstName} waiting for a spot. They get an email.</p>
                    <SubmitButton variant="secondary" size="sm" icon={<Clock />} className="w-full">Move to the waiting list</SubmitButton>
                  </Op>
                )}
                {can('decline', r.status) && (
                  <Op action={act} op="decline">
                    <div className="border-t border-slate-100 pt-4">
                      <label htmlFor="decline-message" className="text-slate-600">A message for the email (optional)</label>
                      <Textarea id="decline-message" name="message" rows={3} maxLength={2000} className="mt-1.5" placeholder="Why, and what they can do instead." />
                    </div>
                    {canRefund && <Checkbox name="refund" label={`Refund the ${formatMoney(paid - refunded, r.currency)} fee`} defaultChecked />}
                    <SubmitButton variant="danger" size="sm" icon={<XCircle />} className="w-full" confirm={`Decline ${name}’s registration? They get an email.`}>Decline</SubmitButton>
                  </Op>
                )}
                {can('cancel', r.status) && (
                  <Op action={act} op="cancel">
                    <div className="border-t border-slate-100 pt-4">
                      <label htmlFor="cancel-message" className="text-slate-600">Cancel (they dropped out, or a mistake). A message for the email (optional)</label>
                      <Textarea id="cancel-message" name="message" rows={2} maxLength={2000} className="mt-1.5" />
                    </div>
                    {canRefund && <Checkbox name="refund" label={`Refund the ${formatMoney(paid - refunded, r.currency)} fee`} />}
                    <SubmitButton variant="secondary" size="sm" icon={<Ban />} className="w-full" confirm={`Cancel ${name}’s registration? They get an email.`}>Cancel the registration</SubmitButton>
                  </Op>
                )}
              </CardBody>
            </Card>
          )}

          {canRefund && (r.status === 'rejected' || r.status === 'cancelled') && (
            <Card>
              <CardHeader title="Refund" />
              <CardBody className="text-sm">
                <Op action={act} op="refund">
                  <p className="text-slate-600">Give back {formatMoney(paid - refunded, r.currency)} to the card it was paid with{extras.purchase?.source === 'demo' ? ' (demo checkout: no money moves)' : ''}.</p>
                  <SubmitButton variant="danger" size="sm" icon={<RotateCcw />} className="w-full" confirm="Refund the fee? This can’t be undone.">Refund the fee</SubmitButton>
                </Op>
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="Office note" subtitle="Only the league’s admins see it." />
            <CardBody>
              <Op action={act} op="note">
                <label htmlFor="office-note" className="sr-only">Office note</label>
                <Textarea id="office-note" name="note" rows={4} maxLength={4000} defaultValue={r.note ?? ''} placeholder="Called the parent on Dec 3: wants the Saturday group." />
                <SubmitButton variant="secondary" size="sm" icon={<Save />}>Save the note</SubmitButton>
              </Op>
            </CardBody>
          </Card>

          <p className="px-1 text-xs text-slate-500">
            Each decision is recorded with your name in the league’s history. Refunds go back to the card and come off the league’s sales.
            {' '}<a href={`/${o.league.slug}/register/${form.slug}`} target="_blank" rel="noopener" className="inline-flex items-center gap-0.5 underline">See the form<ExternalLink className="size-3" aria-hidden /></a>
          </p>
        </div>
      </div>
    </>
  );
}
