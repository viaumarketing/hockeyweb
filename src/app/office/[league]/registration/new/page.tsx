// A new registration form (league admins). It starts as a draft: nobody sees it until it's opened.
import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/PageHeader';
import { adminOffice } from '@/lib/people/context';
import { saveFormAction } from '../actions';
import { editorChoices } from '../choices';
import { FormEditor } from '../FormEditor';

export const metadata: Metadata = { title: 'New registration form' };

export default async function NewRegistrationForm({ params }: PageProps<'/office/[league]/registration/new'>) {
  const o = await adminOffice((await params).league);
  const choices = await editorChoices(o.league);
  return (
    <>
      <PageHeader
        title="New form"
        subtitle="Set what the form asks, the waivers, the fee and the spots. It stays a draft, seen only by the league’s admins, until you open it."
        crumbs={[{ href: `${o.base}/registration`, label: 'Registration' }, { label: 'New form' }]}
      />
      <FormEditor action={saveFormAction.bind(null, o.league.slug, null)} form={null} tz={o.league.timezone} signups={0} submitLabel="Create the form" {...choices} />
    </>
  );
}
