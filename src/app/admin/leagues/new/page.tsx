import Link from 'next/link';
import { ActionForm, FormField, FormFieldset, SlugInput } from '@/components/admin/ActionForm';
import { seasonNameFor, TimezoneSelect } from '@/components/admin/TimezoneSelect';
import { ChoiceCard } from '@/components/commerce/PackageForm';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { todayIn } from '@/lib/dates';
import { env } from '@/lib/env';
import { createLeagueAction } from '../actions';

export const metadata = { title: 'New league' };

const section = 'card space-y-5 p-5';
const heading = 'font-display text-lg font-bold uppercase tracking-wide text-slate-900';

export default async function NewLeague() {
  await requirePlatformAdmin();
  const { timezone } = await getGeneralSettings();
  const today = todayIn(timezone);
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/leagues', label: 'Leagues' }, { label: 'New' }]}
        title="New league"
        subtitle="The league gets its site, its office, the standard penalty list and its first season. Its admins take it from there."
      />
      <ActionForm action={createLeagueAction} className="max-w-3xl space-y-6" aria-label="New league">
        <section className={section} aria-labelledby="l-name">
          <h2 id="l-name" className={heading}>The league</h2>
          <FormField name="name" label="Name">
            <Input id="name" name="name" required maxLength={100} placeholder="Northern Ontario Junior Hockey League" />
          </FormField>
          <FormField name="slug" label="Address" hint="Its site's address on the platform: letters, digits and dashes.">
            <SlugInput name="slug" source="name" prefix={`${new URL(env.appUrl).host}/`} required maxLength={40} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="shortName" label="Short name" hint="Where space is tight: “NOJHL”.">
              <Input id="shortName" name="shortName" maxLength={40} />
            </FormField>
            <FormField name="abbreviation" label="Abbreviation" hint="2 to 8 letters, for its badge.">
              <Input id="abbreviation" name="abbreviation" required maxLength={8} className="uppercase" />
            </FormField>
            <FormField name="level" label="Level" hint="Junior A, U18 AAA, Senior…">
              <Input id="level" name="level" maxLength={60} />
            </FormField>
            <FormField name="region" label="Region">
              <Input id="region" name="region" maxLength={80} placeholder="Northern Ontario" />
            </FormField>
            <FormField name="country" label="Country">
              <Select id="country" name="country" defaultValue="Canada">
                <option value="Canada">Canada</option>
                <option value="United States">United States</option>
                <option value="">Elsewhere</option>
              </Select>
            </FormField>
            <FormField name="timezone" label="Time zone" hint="Game times are shown in it.">
              <TimezoneSelect name="timezone" defaultValue={timezone} />
            </FormField>
          </div>
        </section>

        <section className={section} aria-labelledby="l-season">
          <h2 id="l-season" className={heading}>Its first season</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="seasonName" label="Season">
              <Input id="seasonName" name="seasonName" required maxLength={40} defaultValue={seasonNameFor(today)} />
            </FormField>
            <FormField name="seasonStart" label="Starts" hint="Optional: the office can set it later.">
              <Input id="seasonStart" name="seasonStart" type="date" />
            </FormField>
          </div>
        </section>

        <section className={section} aria-labelledby="l-open">
          <h2 id="l-open" className={heading}>Opening it</h2>
          <FormFieldset name="status" legend="Who sees its site">
            <div className="grid gap-2 sm:grid-cols-2">
              <ChoiceCard name="status" value="hidden" defaultChecked title="Only its staff, for now" detail="Set it up privately, then make it public from here" />
              <ChoiceCard name="status" value="active" title="Everyone" detail="The site is open as soon as it's made" />
            </div>
          </FormFieldset>
          <Checkbox name="listed" defaultChecked label="List it in the league directory" hint="Once it's public. Unlisted leagues are reached by their address." />
        </section>

        <section className={section} aria-labelledby="l-admins">
          <h2 id="l-admins" className={heading}>Its admins</h2>
          <FormField name="adminEmails" label="Email addresses" hint="One per line, or separated by commas. Each gets an email with a link to the office; people without an account are told how to set a password.">
            <Textarea id="adminEmails" name="adminEmails" rows={3} placeholder={'commissioner@league.ca\nstats@league.ca'} />
          </FormField>
        </section>

        <div className="flex items-center justify-end gap-2">
          <Link href="/admin/leagues" className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</Link>
          <SubmitButton pendingText="Creating…">Create league</SubmitButton>
        </div>
      </ActionForm>
    </>
  );
}
