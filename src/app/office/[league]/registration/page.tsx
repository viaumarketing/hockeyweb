// Registration in the league office: the league's forms (a season, a team's tryout or camp), each
// with its registrations to review, approved and on the waiting list, and the money it collected.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ClipboardCheck, ExternalLink, Pencil, Plus, Users } from 'lucide-react';
import { Badge, type Tone } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { formatMoney } from '@/lib/money';
import { adminOffice } from '@/lib/people/context';
import { officeForms } from '@/lib/registration/forms';
import { formPath, officeFormPath } from '@/lib/registration/paths';
import { feeText, formState, kindLabel, spotsLeft, timingText } from '@/lib/registration/rules';
import { teamName } from '@/lib/text';

export const metadata: Metadata = { title: 'Registration' };

const STATE: Record<string, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  upcoming: { label: 'Opens later', tone: 'blue' },
  open: { label: 'Open', tone: 'green' },
  closed: { label: 'Closed', tone: 'neutral' },
};

export default async function RegistrationOffice({ params }: PageProps<'/office/[league]/registration'>) {
  const o = await adminOffice((await params).league);
  const tz = o.league.timezone;
  const list = await officeForms(o.league.id);
  const now = new Date();
  const total = (k: string) => list.reduce((s, f) => s + (f.counts[k] ?? 0), 0);
  const money = new Map<string, number>();
  for (const f of list) if (f.collected) money.set(f.form.currency, (money.get(f.form.currency) ?? 0) + f.collected);
  const collected = [...money].map(([c, n]) => formatMoney(n, c)).join(' + ') || formatMoney(0, list[0]?.form.currency ?? 'cad');
  const newButton = <ButtonLink href={`${o.base}/registration/new`} icon={<Plus />}>New form</ButtonLink>;

  return (
    <>
      <PageHeader
        title="Registration"
        subtitle="Take registrations online for a season, a tryout or a camp. People fill in the form on the league’s website, sign the waivers and pay the fee by card; you review each one here."
        actions={list.length ? newButton : undefined}
      />
      {list.length === 0 ? (
        <Card>
          <Empty className="py-12" icon={<ClipboardCheck />} title="No registration forms yet" action={<ButtonLink href={`${o.base}/registration/new`} icon={<Plus />}>Create a form</ButtonLink>}>
            Choose the questions it asks, the waivers to sign, the fee and the number of spots. It stays a draft until you open it.
          </Empty>
        </Card>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="To review" value={total('submitted')} />
            <Stat label="Approved" value={total('approved')} />
            <Stat label="Waiting list" value={total('waitlist')} />
            <Stat label="Collected" value={<span className="text-2xl">{collected}</span>} hint="Fees paid, less refunds." />
          </div>
          <ul className="space-y-3">
            {list.map(({ form: f, team, season, counts, collected: got, refunded }) => {
              const st = STATE[formState(f, now)];
              const taken = (counts.submitted ?? 0) + (counts.approved ?? 0);
              const left = spotsLeft(f.capacity, taken);
              const facts = [
                kindLabel(f.kind),
                team ? teamName(team) : null,
                season?.name ?? null,
                feeText(f.fee, f.currency),
                f.capacity != null ? `${taken} of ${f.capacity} spots taken${left === 0 ? ' (full)' : ''}` : 'No limit on spots',
                timingText(f, tz, now),
              ].filter(Boolean);
              return (
                <li key={f.id}>
                  <Card className="flex flex-wrap items-center gap-x-5 gap-y-3 p-4 sm:p-5">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2">
                        <Link href={officeFormPath(o.league.slug, f.id)} className="font-display text-lg font-bold text-slate-900 hover:text-brand">{f.title}</Link>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {f.autoApprove && <Badge tone="blue">Approves by itself</Badge>}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-500">{facts.join(' · ')}</p>
                      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                        <span className={counts.submitted ? 'font-semibold text-amber-800' : 'text-slate-600'}>{counts.submitted ?? 0} to review</span>
                        <span className="text-slate-600">{counts.approved ?? 0} approved</span>
                        <span className="text-slate-600">{counts.waitlist ?? 0} on the waiting list</span>
                        {f.fee > 0 && <span className="text-slate-600">{formatMoney(got, f.currency)} collected{refunded ? ` (${formatMoney(refunded, f.currency)} refunded)` : ''}</span>}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <ButtonLink href={officeFormPath(o.league.slug, f.id)} variant={counts.submitted ? 'primary' : 'secondary'} size="sm" icon={<Users />}>Registrations</ButtonLink>
                      <ButtonLink href={`${officeFormPath(o.league.slug, f.id)}/edit`} variant="secondary" size="sm" icon={<Pencil />}>Edit</ButtonLink>
                      <ButtonLink href={`${formPath(o.league.slug, f.slug)}${f.status === 'draft' ? '?preview=1' : ''}`} variant="ghost" size="sm" icon={<ExternalLink />} target="_blank" rel="noopener">
                        {f.status === 'draft' ? 'Preview' : 'See the form'}
                      </ButtonLink>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
