// /join?plan=<slug>: a league signs up. The person signs in first (they become the league's
// admin), gives the league's details and chooses the plan, then pays on Stripe's checkout page.
// The league is made hidden; its office opens as soon as the plan is paid for.
import Link from 'next/link';
import { ActionForm, FormField, FormFieldset, SlugInput } from '@/components/admin/ActionForm';
import { seasonNameFor, TimezoneSelect } from '@/components/admin/TimezoneSelect';
import { ChoiceCard } from '@/components/commerce/PackageForm';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requireViewer } from '@/lib/auth/viewer';
import { onSale, planBySlug, publicPlans } from '@/lib/billing/plans';
import { teamLimitLabel } from '@/lib/billing/rules';
import { signupOpen } from '@/lib/billing/signup';
import { getGeneralSettings, platformName } from '@/lib/commerce/settings';
import { todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { formatMoney } from '@/lib/money';
import { joinAction } from './actions';

export const metadata = { title: 'Put your league online', robots: { index: false } };

const section = 'card space-y-5 p-5';
const heading = 'font-display text-lg font-bold uppercase tracking-wide text-slate-900';

export default async function JoinPage({ searchParams }: PageProps<'/join'>) {
  const sp = await searchParams;
  const slug = typeof sp.plan === 'string' ? sp.plan : '';
  const viewer = await requireViewer(`/join${slug ? `?plan=${encodeURIComponent(slug)}` : ''}`);
  const [general, name, listed] = await Promise.all([getGeneralSettings(), platformName(), publicPlans()]);
  const asked = slug ? await planBySlug(slug) : null;
  // an unlisted plan can be offered by its link
  const plans = asked && onSale(asked) && !listed.some(p => p.id === asked.id) ? [asked, ...listed] : listed;
  const chosen = (asked && onSale(asked) ? asked : null) ?? plans.find(p => p.highlight) ?? plans[0] ?? null;
  const help = general.supportEmail;

  if (!signupOpen() || !plans.length) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <h1 className="font-display text-3xl font-extrabold uppercase tracking-tight">Put your league on {name}</h1>
        <Notice tone="info" className="mt-6" title="Sign-ups aren't open yet">
          {help ? <>Write to <a className="link" href={`mailto:${help}`}>{help}</a> and we&apos;ll set your league up.</> : "We'll open sign-ups soon."}
        </Notice>
      </main>
    );
  }

  const today = todayIn(general.timezone);
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <p className="eyebrow">For leagues</p>
      <h1 className="mt-2 font-display text-3xl font-extrabold uppercase tracking-tight sm:text-4xl">Put your league on {name}</h1>
      <p className="mt-2 text-slate-600">
        Tell us about the league and choose its plan. You&apos;ll be its first admin, and you can invite the rest of your staff once it&apos;s set up.
        The site stays private until you make it public.
      </p>

      <ActionForm action={joinAction} className="mt-8 space-y-6" aria-label="League sign-up">
        <section className={section} aria-labelledby="j-plan">
          <h2 id="j-plan" className={heading}>The plan</h2>
          <FormFieldset name="planId" legend="Billed once a year">
            <div className="grid gap-2">
              {plans.map(p => (
                <ChoiceCard key={p.id} name="planId" value={String(p.id)} defaultChecked={p.id === chosen?.id}
                  title={<span className="flex flex-wrap items-baseline justify-between gap-x-3"><span>{p.name}</span><span className="tabular-nums">{formatMoney(p.amount, p.currency, { compact: true })} a year</span></span>}
                  detail={[p.tagline, teamLimitLabel(p.maxTeams), p.trialDays ? `${p.trialDays} days free` : null].filter(Boolean).join(' · ')} />
              ))}
            </div>
          </FormFieldset>
          <p className="text-sm text-slate-500"><Link href="/pricing" className="link">Compare the plans</Link></p>
        </section>

        <section className={section} aria-labelledby="j-league">
          <h2 id="j-league" className={heading}>The league</h2>
          <FormField name="name" label="Name">
            <Input id="name" name="name" required maxLength={100} placeholder="Northern Ontario Junior Hockey League" />
          </FormField>
          <FormField name="slug" label="Address" hint="Its site's address: letters, digits and dashes. It can have its own domain later.">
            <SlugInput name="slug" source="name" prefix={`${new URL(env.appUrl).host}/`} required maxLength={40} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="shortName" label="Short name" hint="Where space is tight: “NOJHL”.">
              <Input id="shortName" name="shortName" maxLength={40} />
            </FormField>
            <FormField name="abbreviation" label="Abbreviation" hint="2 to 8 letters, for its badge.">
              <Input id="abbreviation" name="abbreviation" required maxLength={8} className="uppercase" />
            </FormField>
            <FormField name="level" label="Level" hint="Junior A, U18 AAA, Senior, Rec…">
              <Input id="level" name="level" maxLength={60} />
            </FormField>
            <FormField name="region" label="Region">
              <Input id="region" name="region" maxLength={80} />
            </FormField>
            <FormField name="country" label="Country">
              <Select id="country" name="country" defaultValue="Canada">
                <option value="Canada">Canada</option>
                <option value="United States">United States</option>
                <option value="">Elsewhere</option>
              </Select>
            </FormField>
            <FormField name="timezone" label="Time zone" hint="Game times are shown in it.">
              <TimezoneSelect name="timezone" defaultValue={general.timezone} />
            </FormField>
          </div>
          <FormField name="seasonName" label="Its current season" hint="More seasons can be added from the office.">
            <Input id="seasonName" name="seasonName" required maxLength={40} defaultValue={seasonNameFor(today)} className="max-w-48" />
          </FormField>
        </section>

        <section className={section} aria-labelledby="j-billing">
          <h2 id="j-billing" className={heading}>Billing contact</h2>
          <p className="-mt-2 text-sm text-slate-600">Receipts and reminders go here and to the league&apos;s admins.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="billingName" label="Name or organization">
              <Input id="billingName" name="billingName" maxLength={120} />
            </FormField>
            <FormField name="billingEmail" label="Email">
              <Input id="billingEmail" name="billingEmail" type="email" required maxLength={254} defaultValue={viewer.email} />
            </FormField>
          </div>
        </section>

        <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-slate-500">
            Payment is taken on Stripe&apos;s secure page. The plan renews each year; stop renewal any time from the office.
            {general.termsText?.trim() ? <> By continuing you agree to the <Link href="/terms" className="link">terms</Link>.</> : null}
          </p>
          <SubmitButton size="lg" pendingText="Setting up…">Continue to payment</SubmitButton>
        </div>
      </ActionForm>
    </main>
  );
}
