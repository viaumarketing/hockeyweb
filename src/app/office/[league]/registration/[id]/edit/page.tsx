// Change a registration form (league admins), or delete one nobody registered for.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { adminOffice, idOf } from '@/lib/people/context';
import { formById } from '@/lib/registration/forms';
import { officeFormPath } from '@/lib/registration/paths';
import { localInput } from '@/lib/registration/rules';
import { signupCounts } from '@/lib/registration/signups';
import { deleteFormAction, saveFormAction } from '../../actions';
import { editorChoices } from '../../choices';
import { FormEditor } from '../../FormEditor';

export const metadata: Metadata = { title: 'Edit registration form' };

export default async function EditRegistrationForm({ params }: PageProps<'/office/[league]/registration/[id]/edit'>) {
  const { league, id } = await params;
  const o = await adminOffice(league);
  const form = await formById(o.league.id, idOf(id));
  if (!form) notFound();
  const tz = o.league.timezone;
  const [choices, counts] = await Promise.all([editorChoices(o.league, form.teamId), signupCounts(form.id)]);
  const signups = Object.values(counts).reduce((s, n) => s + n, 0);
  return (
    <>
      <PageHeader
        title="Edit form"
        subtitle={form.title}
        crumbs={[{ href: `${o.base}/registration`, label: 'Registration' }, { href: officeFormPath(o.league.slug, form.id), label: form.title }, { label: 'Edit' }]}
      />
      <FormEditor
        action={saveFormAction.bind(null, o.league.slug, form.id)}
        form={{
          title: form.title, kind: form.kind, slug: form.slug, intro: form.intro, fee: form.fee ? (form.fee / 100).toFixed(2) : '', currency: form.currency,
          capacity: form.capacity, opensAt: localInput(form.opensAt, tz), closesAt: localInput(form.closesAt, tz), autoApprove: form.autoApprove,
          status: form.status, seasonId: form.seasonId, teamId: form.teamId, questions: form.questions, waivers: form.waivers,
        }}
        tz={tz}
        signups={signups}
        submitLabel="Save the form"
        {...choices}
      />
      <Card className="mt-8">
        <CardHeader title="Delete the form" />
        <CardBody className="text-sm text-slate-600">
          {signups > 0 ? (
            <p>This form has {signups} {signups === 1 ? 'registration' : 'registrations'}, so it can’t be deleted. Close it instead: it stays here with its registrations.</p>
          ) : (
            <form action={deleteFormAction.bind(null, o.league.slug, form.id)} className="flex flex-wrap items-center justify-between gap-3">
              <p>Nobody has registered yet. Deleting takes the form off the website for good.</p>
              <SubmitButton variant="danger" size="sm" icon={<Trash2 />} confirm={`Delete “${form.title}”? This can’t be undone.`}>Delete the form</SubmitButton>
            </form>
          )}
        </CardBody>
      </Card>
    </>
  );
}
