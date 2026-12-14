import type { Metadata } from 'next';
import { CheckField, FormFooter, SelectField, StateForm } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { leagueLocale, offersSwitch } from '@/lib/i18n/server';
import { adminOffice } from '@/lib/people/context';
import { mediaUrl } from '@/lib/storage-url';
import { saveBranding, saveLanguages } from '../actions';
import { settingsTabs } from '../tabs';
import { BrandingForm } from './BrandingForm';

export const metadata: Metadata = { title: 'Logo & colours' };

export default async function BrandingPage({ params }: PageProps<'/office/[league]/settings/branding'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  return (
    <>
      <PageHeader title="League settings" subtitle="How the league appears on its website, in the platform's league directory and in emails." />
      <SectionTabs tabs={settingsTabs(o.base)} active="branding" />
      <Card>
        <CardBody>
          <BrandingForm
            action={saveBranding.bind(null, league.slug)}
            look={{
              name: league.name, shortName: league.shortName, abbreviation: league.abbreviation, tagline: league.tagline,
              logoUrl: mediaUrl(league.logoKey), primaryColor: league.primaryColor, secondaryColor: league.secondaryColor,
            }}
          />
        </CardBody>
      </Card>
      <Card className="mt-6">
        <CardHeader
          title="Website language"
          subtitle="The language of the league’s website and of the emails fans get about the league (each fan can pick their own in their account). The office and the scoring console stay in English."
        />
        <CardBody>
          <StateForm action={saveLanguages.bind(null, league.slug)} fieldPrefix="lang-">
            <div className="grid max-w-xl gap-4">
              <SelectField
                name="language"
                label="Site language"
                value={leagueLocale(league.settings)}
                options={[{ value: 'en', label: 'English' }, { value: 'fr', label: 'French (Français)' }]}
              />
              <CheckField
                name="switcher"
                label="Let visitors switch between English and French"
                hint="The site’s menu gets a link to the other language. Each visitor’s choice is kept on their device for a year."
                checked={offersSwitch(league.settings)}
              />
            </div>
            <FormFooter><SubmitButton>Save the language</SubmitButton></FormFooter>
          </StateForm>
        </CardBody>
      </Card>
    </>
  );
}
