import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { TimezoneSelect } from '@/components/admin/TimezoneSelect';
import { Card, CardHeader } from '@/components/ui/Card';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { getSecuritySettings } from '@/lib/accounts/twostep-rule';
import { isPlatformOwner } from '@/lib/auth/permissions';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { CURRENCIES } from '@/lib/money';
import { saveGeneralAction, saveStoreAction } from './actions';
import { saveSecurityAction } from './security-actions';

export const metadata = { title: 'Settings' };

export default async function SettingsAdmin() {
  const viewer = await requirePlatformAdmin();
  const [g, s, sec] = await Promise.all([getGeneralSettings(), getStoreSettings(), getSecuritySettings()]);
  return (
    <>
      <PageHeader title="Settings" subtitle="The platform's name and policies, and how the store shares its money." />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardHeader title="The platform" />
          <ActionForm action={saveGeneralAction} className="space-y-5 p-5" aria-label="Platform settings">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField name="name" label="Name" hint={`Shown across the platform: its pages, emails, the store, receipts and Stripe. Empty: “${env.platformName}” (PLATFORM_NAME). The Sportnex logo shows while the name is Sportnex; any other name shows as text beside the icon.`}>
                <Input id="name" name="name" maxLength={60} defaultValue={g.name ?? ''} placeholder={env.platformName} />
              </FormField>
              <FormField name="supportEmail" label="Support email" hint="Where buyers write for help: on receipts and the store's questions.">
                <Input id="supportEmail" name="supportEmail" type="email" defaultValue={g.supportEmail ?? ''} placeholder="help@example.com" />
              </FormField>
              <FormField name="timezone" label="Time zone" hint="For season passes' last days and the monthly reports.">
                <TimezoneSelect name="timezone" defaultValue={g.timezone} />
              </FormField>
            </div>
            <FormField name="termsText" label="Terms of sale" hint="Shown to buyers before they pay. Separate paragraphs with a blank line.">
              <Textarea id="termsText" name="termsText" rows={8} maxLength={60000} defaultValue={g.termsText ?? ''} />
            </FormField>
            <FormField name="privacyText" label="Privacy policy" hint="What the platform keeps about people and why.">
              <Textarea id="privacyText" name="privacyText" rows={8} maxLength={60000} defaultValue={g.privacyText ?? ''} />
            </FormField>
            <div className="flex justify-end"><SubmitButton pendingText="Saving…">Save</SubmitButton></div>
          </ActionForm>
        </Card>

        <Card className="self-start">
          <CardHeader title="The store" />
          <ActionForm action={saveStoreAction} className="space-y-5 p-5" aria-label="Store settings">
            <FormField name="currency" label="Currency for new prices">
              <Select id="currency" name="currency" defaultValue={s.currency} className="w-32 uppercase">
                {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
              </Select>
            </FormField>
            <FormField name="leagueSharePct" label="Leagues' share of platform packages" hint="Split among the covered leagues by watch time.">
              <div className="flex items-center gap-2">
                <Input id="leagueSharePct" name="leagueSharePct" type="number" min={0} max={100} step="0.5" defaultValue={s.leagueSharePct} className="w-24 tabular-nums" />
                <span className="text-sm text-slate-500">%</span>
              </div>
            </FormField>
            <FormField name="platformFeePct" label="Fee on what leagues sell" hint="Taken from each league's own packages and game passes.">
              <div className="flex items-center gap-2">
                <Input id="platformFeePct" name="platformFeePct" type="number" min={0} max={100} step="0.5" defaultValue={s.platformFeePct} className="w-24 tabular-nums" />
                <span className="text-sm text-slate-500">%</span>
              </div>
            </FormField>
            <FormField name="storeNotice" label="Store notice" hint="One line above the packages: “Playoff prices end Friday”. Empty for none.">
              <Input id="storeNotice" name="storeNotice" maxLength={200} defaultValue={s.storeNotice ?? ''} />
            </FormField>
            <FormField name="planGraceDays" label="Grace period for league plans" hint="How long a league's site and office stay open after its plan runs out unpaid. Then the office opens only to billing and the site is paused.">
              <div className="flex items-center gap-2">
                <Input id="planGraceDays" name="planGraceDays" type="number" min={0} max={90} step="1" defaultValue={s.planGraceDays} className="w-24 tabular-nums" />
                <span className="text-sm text-slate-500">days</span>
              </div>
            </FormField>
            <div className="flex justify-end"><SubmitButton pendingText="Saving…">Save</SubmitButton></div>
          </ActionForm>
        </Card>

        <Card className="self-start">
          <CardHeader title="Sign-in" subtitle="Leagues set their own rule for their staff, in their office settings." />
          <form action={saveSecurityAction} className="space-y-4 p-5" aria-label="Sign-in rule">
            <Checkbox name="twoStepAdmins" defaultChecked={sec.twoStepAdmins} disabled={!isPlatformOwner(viewer)}
              label="Platform admins must use two-step sign-in"
              hint="An admin without it is asked to set it up before the console or an office opens for them. Locked out? A person’s page in People & roles can turn it off; TWO_STEP_OFF does it at startup." />
            {isPlatformOwner(viewer)
              ? <div className="flex justify-end"><SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton></div>
              : <p className="text-xs text-slate-500">Only an owner can change it.</p>}
          </form>
        </Card>
      </div>
    </>
  );
}
