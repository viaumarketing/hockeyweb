// One registration form in the office: its registrations (filtered by status, searched by name or
// email, downloaded as a spreadsheet), opening and closing it, and links to edit and preview it.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Download, ExternalLink, Lock, Pencil, Search, Unlock, Users } from 'lucide-react';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Field';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { leagueSells } from '@/lib/billing/standing';
import { shortDate } from '@/lib/commerce/pricing';
import { storeOpen } from '@/lib/commerce/stripe-sync';
import { ageOn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { formatMoney } from '@/lib/money';
import { adminOffice, idOf } from '@/lib/people/context';
import { formById, formSeason, takenSpots } from '@/lib/registration/forms';
import { formPath, officeFormPath, officeSignupPath } from '@/lib/registration/paths';
import {
  ageDay, feeText, formState, isSignupStatus, kindLabel, paymentDue, SIGNUP_STATUSES, spotsLeft, STATUS_LABEL, statusLabel, statusTone, timingText,
} from '@/lib/registration/rules';
import { officeSignups, signupCounts } from '@/lib/registration/signups';
import { one } from '@/lib/site/params';
import { teamName } from '@/lib/text';
import { formStatusAction } from '../actions';

export const metadata: Metadata = { title: 'Registrations' };

const STATE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  upcoming: { label: 'Opens later', tone: 'blue' },
  open: { label: 'Open', tone: 'green' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export default async function RegistrationFormOffice({ params, searchParams }: PageProps<'/office/[league]/registration/[id]'>) {
  const { league, id } = await params;
  const o = await adminOffice(league);
  const form = await formById(o.league.id, idOf(id));
  if (!form) notFound();
  const sp = await searchParams;
  const status = isSignupStatus(one(sp.status)) ? one(sp.status) : '';
  const q = one(sp.q).trim().slice(0, 80);
  const tz = o.league.timezone;
  const now = new Date();
  const [rows, counts, season, taken, team, sells] = await Promise.all([
    officeSignups(form.id, { status, q }),
    signupCounts(form.id),
    formSeason(o.league.id, form),
    takenSpots(form.id, { now }),
    form.teamId ? leagueTeams(o.league.id).then(t => t.get(form.teamId!) ?? null) : Promise.resolve(null),
    form.fee > 0 ? leagueSells(o.league.id) : Promise.resolve(true),
  ]);
  const all = Object.values(counts).reduce((s, n) => s + n, 0);
  const st = formState(form, now);
  const left = spotsLeft(form.capacity, taken);
  const day = ageDay({ seasonStart: season?.startDate, closesAt: form.closesAt, tz, now });
  const here = officeFormPath(o.league.slug, form.id);
  const qs = (s: string) => {
    const p = new URLSearchParams();
    if (s) p.set('status', s);
    if (q) p.set('q', q);
    const t = p.toString();
    return t ? `?${t}` : '';
  };
  const facts = [
    kindLabel(form.kind),
    team ? teamName(team) : 'The whole league',
    season ? `${season.name} season` : null,
    feeText(form.fee, form.currency),
    form.capacity != null ? `${taken} of ${form.capacity} spots taken` : 'No limit on spots',
    timingText(form, tz, now),
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/registration`, label: 'Registration' }, { label: form.title }]}
        eyebrow={<span className="flex flex-wrap items-center gap-2"><Badge tone={STATE[st].tone}>{STATE[st].label}</Badge>{form.autoApprove && <Badge tone="blue">Approves by itself</Badge>}</span>}
        title={form.title}
        subtitle={facts.join(' · ')}
        actions={
          <>
            <ButtonLink href={`${here}/edit`} variant="secondary" size="sm" icon={<Pencil />}>Edit</ButtonLink>
            <ButtonLink href={`${formPath(o.league.slug, form.slug)}${form.status === 'draft' ? '?preview=1' : ''}`} variant="secondary" size="sm" icon={<ExternalLink />} target="_blank" rel="noopener">
              {form.status === 'draft' ? 'Preview' : 'See the form'}
            </ButtonLink>
            <form action={formStatusAction.bind(null, o.league.slug, form.id)}>
              <input type="hidden" name="status" value={form.status === 'open' ? 'closed' : 'open'} />
              {form.status === 'open'
                ? <SubmitButton variant="secondary" size="sm" icon={<Lock />} confirm="Close the form? It takes no more registrations.">Close the form</SubmitButton>
                : <SubmitButton size="sm" icon={<Unlock />}>Open the form</SubmitButton>}
            </form>
          </>
        }
      />

      {form.fee > 0 && !storeOpen() && (
        <Notice tone="warning" className="mb-6" title="Card payments aren’t set up">
          People can fill in the form, but they can’t pay the fee until the platform’s Stripe account is connected. Contact the platform team.
        </Notice>
      )}
      {form.fee > 0 && storeOpen() && !sells && (
        <Notice tone="warning" className="mb-6" title="The league can’t take payments right now">
          The league’s plan doesn’t include online payments, or its website is paused. People can’t pay the fee until that’s sorted out under Plan &amp; billing.
        </Notice>
      )}
      {st === 'open' && left === 0 && (
        <Notice tone="info" className="mb-6">The form is full: new registrations go on the waiting list without paying. Approve one from the waiting list and they get a link to pay.</Notice>
      )}

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PillLinks items={[
          { href: `${here}${qs('')}`, label: `All (${all})`, active: !status },
          ...SIGNUP_STATUSES.filter(s => counts[s] || s === status).map(s => ({ href: `${here}${qs(s)}`, label: `${STATUS_LABEL[s]} (${counts[s] ?? 0})`, active: status === s })),
        ]} />
        <div className="flex flex-wrap items-center gap-2">
          <form method="get" action={here} role="search" className="flex items-center gap-2">
            {status && <input type="hidden" name="status" value={status} />}
            <label htmlFor="signup-search" className="sr-only">Search by name or email</label>
            <Input id="signup-search" name="q" type="search" defaultValue={q} placeholder="Name or email" maxLength={80} className="h-8 w-48 text-sm" />
            <Button type="submit" variant="secondary" size="sm" icon={<Search />}>Search</Button>
          </form>
          {all > 0 && <ButtonLink href={`${here}/signups.csv${qs(status)}`} variant="ghost" size="sm" icon={<Download />}>Spreadsheet</ButtonLink>}
        </div>
      </div>

      {all === 0 ? (
        <Card>
          <Empty className="py-12" icon={<Users />} title="No registrations yet">
            {form.status === 'draft'
              ? 'The form is a draft. Preview it, then open it to start taking registrations.'
              : st === 'upcoming' ? `The form takes registrations from ${shortDate(form.opensAt, tz)}.` : 'Registrations show here as people send them. Share the form’s address to get the word out.'}
          </Empty>
        </Card>
      ) : rows.length === 0 ? (
        <Card><Empty className="py-10" title="No registrations match">Try another name or status.</Empty></Card>
      ) : (
        <Card>
          <div className="relative overflow-x-auto">
            <table className="data-table w-full text-sm">
              <thead>
                <tr><th>Player</th><th>Born</th><th>Sent</th><th>Status</th><th>Fee</th><th>Team</th></tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const age = r.birthdate ? ageOn(r.birthdate, day) : null;
                  return (
                    <tr key={r.id}>
                      <td className="min-w-48">
                        <Link href={officeSignupPath(o.league.slug, form.id, r.id)} className="font-semibold text-slate-900 hover:text-brand hover:underline">{r.lastName}, {r.firstName}</Link>
                        <span className="block break-all text-xs text-slate-500">{r.email}</span>
                      </td>
                      <td className="whitespace-nowrap">{r.birthdate ? `${r.birthdate}${age != null ? ` (${age})` : ''}` : '—'}</td>
                      <td className="whitespace-nowrap">{shortDate(r.createdAt, tz)}</td>
                      <td className="whitespace-nowrap"><Badge tone={statusTone(r.status)}>{statusLabel(r.status)}</Badge></td>
                      <td className="whitespace-nowrap">
                        {r.paidAt ? <span className="text-emerald-700">Paid {formatMoney(r.amount, r.currency)}</span>
                          : paymentDue(r) ? <span className="text-amber-800">Due {formatMoney(r.amount, r.currency)}</span>
                            : r.amount > 0 ? <span className="text-slate-500">Not paid</span> : <span className="text-slate-500">Free</span>}
                      </td>
                      <td>{r.team ? teamName(r.team) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
