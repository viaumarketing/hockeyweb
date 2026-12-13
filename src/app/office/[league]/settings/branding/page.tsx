import type { Metadata } from 'next';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Card, CardBody } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { adminOffice } from '@/lib/people/context';
import { mediaUrl } from '@/lib/storage-url';
import { saveBranding } from '../actions';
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
    </>
  );
}
