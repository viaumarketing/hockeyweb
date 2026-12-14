// The page editor, for a new page and an existing one: its title, address and text (Markdown, with a
// preview), its French version, and whether it is published and in the menu.
import { CheckField, SelectField, StateForm, TextField } from '@/components/people/form';
import { MarkdownField } from '@/components/people/MarkdownField';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { Office } from '@/lib/people/context';
import type { SitePage } from '@/lib/site/pages';
import { savePage } from './actions';

export function PageForm({ o, page, teamId, siteName, address }: {
  o: Office;
  page: SitePage | null;
  /** the team whose website the page is for (null: the league's) */
  teamId: number | null;
  siteName: string;
  /** the website's address, to show before the page's own: https://tjhl.sportnex.app */
  address: string;
}) {
  const hasFrench = !!(page?.titleFr || page?.bodyFr);
  const french = o.league.settings?.languages?.switcher || o.league.settings?.languages?.default === 'fr';
  return (
    <StateForm action={savePage.bind(null, o.league.slug, page?.id ?? null, teamId)}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardBody className="space-y-5">
              <TextField name="title" label="Title" value={page?.title} maxLength={120} required className="[&_input]:h-12 [&_input]:text-lg [&_input]:font-semibold"
                hint="Also the page’s name in the menu." />
              <MarkdownField name="body" label="Text" value={page?.body} rows={18} placeholder="Write the page…" />
            </CardBody>
          </Card>
          <Card>
            <details open={hasFrench} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 focus-visible:outline-2 focus-visible:outline-brand">
                <span>
                  <span className="block font-display text-lg font-bold uppercase tracking-wide text-slate-900">French version</span>
                  <span className="block text-sm text-slate-500">
                    {french ? 'Visitors who read the site in French see it.' : 'For a league whose site is in French too. Leave it empty otherwise.'}
                  </span>
                </span>
                <span aria-hidden className="text-sm font-semibold text-brand group-open:hidden">Show</span>
                <span aria-hidden className="hidden text-sm font-semibold text-brand group-open:inline">Hide</span>
              </summary>
              <div className="space-y-5 border-t border-slate-100 p-5" lang="fr">
                <TextField name="titleFr" label="French title" value={page?.titleFr} maxLength={120} />
                <MarkdownField name="bodyFr" label="French text" value={page?.bodyFr} rows={12} hint="Empty: French readers see the English text." />
              </div>
            </details>
          </Card>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader title="Publishing" />
            <CardBody className="space-y-5">
              <SelectField name="status" label="Status" value={page?.status ?? 'draft'}
                options={[{ value: 'draft', label: 'Draft: only the office sees it' }, { value: 'published', label: 'Published: on the website' }]} />
              <CheckField name="menu" label="Show in the menu" checked={page ? page.menu : true}
                hint="Listed in the website’s menu and footer once published. Order it under Menu." />
              <SubmitButton className="w-full" pendingText="Saving…">{page ? 'Save page' : 'Save'}</SubmitButton>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Details" />
            <CardBody className="space-y-5">
              <div>
                <p className="mb-1.5 text-sm font-medium text-slate-800">Website</p>
                <p className="text-sm text-slate-600">{siteName}</p>
              </div>
              <TextField name="slug" label="Address" value={page?.slug} maxLength={120} placeholder="Made from the title"
                hint={<>
                  <span className="break-all">{address.replace(/^https?:\/\//, '')}/p/{page?.slug || '…'}</span>
                  <span className="mt-1 block">{page?.status === 'published' ? 'Changing it breaks links already shared.' : 'Letters, digits and dashes; leave empty to make it from the title.'}</span>
                </>} />
            </CardBody>
          </Card>
        </aside>
      </div>
    </StateForm>
  );
}
