import type { Metadata } from 'next';
import { ExternalLink } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { MarkdownField } from '@/components/people/MarkdownField';
import { SectionTabs } from '@/components/people/SectionTabs';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { adminOffice } from '@/lib/people/context';
import { allZones, COMMON_ZONES } from '@/lib/people/timezones';
import { saveProfile } from './actions';
import { settingsTabs } from './tabs';

export const metadata: Metadata = { title: 'League settings' };

const SOCIAL: [string, string, string][] = [
  ['facebook', 'Facebook', 'https://facebook.com/…'],
  ['instagram', 'Instagram', 'https://instagram.com/…'],
  ['x', 'X (Twitter)', 'https://x.com/…'],
  ['youtube', 'YouTube', 'https://youtube.com/@…'],
  ['tiktok', 'TikTok', 'https://tiktok.com/@…'],
];

export default async function SettingsPage({ params }: PageProps<'/office/[league]/settings'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const site = await leagueAbsoluteUrl(league);
  const common = new Set(COMMON_ZONES.map(([z]) => z));
  const others = allZones().filter(z => !common.has(z));
  const social = (league.social || {}) as Record<string, string | undefined>;
  return (
    <>
      <PageHeader
        title="League settings"
        subtitle="How the league appears on its website, in the platform's league directory and in emails."
        actions={<ButtonLink href={`/${league.slug}`} variant="secondary" size="sm" icon={<ExternalLink className="size-4" />} target="_blank">View site</ButtonLink>}
      />
      <SectionTabs tabs={settingsTabs(o.base)} active="profile" />
      <StateForm action={saveProfile.bind(null, league.slug)} className="space-y-6">
        <Card>
          <CardHeader title="Profile" subtitle={<>The league&apos;s address on the platform is <span className="font-medium text-slate-700">{site}</span>.</>} />
          <CardBody className="grid gap-5 sm:grid-cols-2">
            <TextField name="name" label="League name" value={league.name} required maxLength={120} className="sm:col-span-2" />
            <TextField name="shortName" label="Short name" value={league.shortName} maxLength={40} hint="Shown in the header and on small screens: “Great Lakes JHL”." />
            <TextField name="abbreviation" label="Abbreviation" value={league.abbreviation} required maxLength={8} hint="2 to 6 letters: GLJHL." />
            <TextField name="level" label="Level" value={league.level} maxLength={60} placeholder="Junior A, U15 AAA, Senior…" />
            <TextField name="region" label="Region" value={league.region} maxLength={80} placeholder="Province, state or area" />
            <TextField name="country" label="Country" value={league.country} maxLength={60} />
            <SelectField name="timezone" label="Time zone" value={league.timezone} hint="Game times are entered and shown on this clock.">
              <optgroup label="Common">
                {COMMON_ZONES.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
              </optgroup>
              <optgroup label="Every time zone">
                {others.map(z => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
              </optgroup>
            </SelectField>
            <TextField name="tagline" label="Tagline" value={league.tagline} maxLength={160} className="sm:col-span-2" hint="One line under the league's name in the header." />
            <div className="sm:col-span-2">
              <MarkdownField name="about" label="About the league" value={league.about} rows={8} placeholder="The league's story, its history, how to join…" />
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Contact & social" subtitle="Shown in the footer of every page of the league's site." />
          <CardBody className="grid gap-5 sm:grid-cols-2">
            <TextField name="contactEmail" type="email" label="Contact email" value={league.contactEmail} maxLength={254} hint="Also the reply-to address of the league's emails." />
            <TextField name="contactPhone" type="tel" label="Phone" value={league.contactPhone} maxLength={40} />
            <TextAreaField name="mailingAddress" label="Mailing address" value={league.mailingAddress} rows={3} maxLength={300} />
            <TextField name="websiteUrl" label="Another website" value={league.websiteUrl} maxLength={300} placeholder="https://" />
            {SOCIAL.map(([k, label, ph]) => (
              <TextField key={k} name={`social_${k}`} label={label} value={social[k]} maxLength={300} placeholder={ph} />
            ))}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Visibility" />
          <CardBody className="grid gap-5 sm:grid-cols-2">
            <SelectField
              name="status"
              label="Status"
              value={league.status}
              hint="Hidden: only the league's staff see the site, while it is being set up."
              options={[
                { value: 'active', label: 'Active: the site is public' },
                { value: 'hidden', label: 'Hidden: staff only' },
                ...(isPlatformAdmin(o.viewer) || league.status === 'archived' ? [{ value: 'archived', label: 'Archived: kept, not public' }] : []),
              ]}
            />
            <div className="pt-7">
              <CheckField name="listed" checked={league.listed} label="List the league in the platform's directory" hint="People find it on the Leagues page and with the packages that include it." />
            </div>
            <div className="sm:col-span-2">
              <CheckField name="historyComplete" checked={league.settings.historyComplete === true} label="The site has every game"
                hint="Turn this on once every season of the league's history is entered. Career milestones (a first goal, a 100th point) and big nights (a hat trick) then show on game pages, recaps, player pages and the record book." />
            </div>
          </CardBody>
        </Card>
        <FormFooter className="border-0 pt-0">
          <SubmitButton pendingText="Saving…">Save settings</SubmitButton>
        </FormFooter>
      </StateForm>
    </>
  );
}
