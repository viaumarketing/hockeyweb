import type { Metadata } from 'next';
import { BarChart3, ChevronDown, Trash2 } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { invalidateLeague } from '@/lib/cache';
import { AUTO, WINNERS } from '@/lib/people/award-rules';
import { awardTypesOf, ensureAwards, nextSortOrder, type AwardType } from '@/lib/people/awards';
import { adminOffice } from '@/lib/people/context';
import { createAwardType, deleteAwardType, saveAwardType } from '../actions';
import { awardTabs } from '../tabs';

export const metadata: Metadata = { title: 'The awards' };

const AUTO_OPTIONS = [{ value: '', label: 'No: the league names the winner' }, ...Object.entries(AUTO).map(([value, a]) => ({ value, label: `${a.name}: ${a.how.split(' (')[0].split(', among')[0].toLowerCase()}` }))];
const WINNER_OPTIONS = Object.entries(WINNERS).map(([value, label]) => ({ value, label }));

function TypeFields({ t, sort }: { t?: AwardType; sort: number }) {
  return (
    <>
      <TextField name="name" label="Name" value={t?.name} maxLength={80} required />
      <TextAreaField name="description" label="Description" rows={2} value={t?.description} maxLength={500} />
      <SelectField name="winner" label="Who wins it" value={t?.winner ?? 'player'} options={WINNER_OPTIONS} />
      <SelectField name="auto" label="Decided by the stats" value={t?.auto ?? ''} options={AUTO_OPTIONS} hint="The stats name the winner (and who wins it) themselves; the league can still settle a tie." />
      <TextField name="sortOrder" label="Order" type="number" min={0} max={99999} value={t?.sortOrder ?? sort} hint="Lower numbers show first." className="sm:max-w-40" />
    </>
  );
}

export default async function AwardTypesPage({ params }: PageProps<'/office/[league]/awards/types'>) {
  const o = await adminOffice((await params).league);
  if (await ensureAwards(o.league)) invalidateLeague(o.league.id);
  const [types, sort] = await Promise.all([awardTypesOf(o.league.id, { retired: true }), nextSortOrder(o.league.id)]);
  const slug = o.league.slug;

  return (
    <>
      <PageHeader title="Awards & records" subtitle="The awards the league gives each season, in the order the league site shows them." />
      <SectionTabs tabs={awardTabs(o.base)} active="types" />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="min-w-0">
          <CardHeader title={`${types.length} award${types.length === 1 ? '' : 's'}`} subtitle="Retire an award the league no longer gives: its past winners stay on the site." />
          <ul className="divide-y divide-slate-100">
            {types.map(t => (
              <li key={t.id}>
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-slate-50 sm:px-5 [&::-webkit-details-marker]:hidden">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                        {t.name}
                        {t.auto && <Badge tone="blue"><BarChart3 className="mr-1 size-3" aria-hidden />Stats</Badge>}
                        {!t.active && <Badge tone="neutral">Retired</Badge>}
                      </p>
                      <p className="truncate text-sm text-slate-500">{t.how || WINNERS[t.winner as keyof typeof WINNERS]}</p>
                    </div>
                    <ChevronDown className="size-4 shrink-0 text-slate-400 transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <div className="border-t border-slate-100 bg-slate-50/50 px-4 py-4 sm:px-5">
                    <StateForm action={saveAwardType.bind(null, slug, t.id)} className="grid gap-4" fieldPrefix={`t${t.id}-`}>
                      <TypeFields t={t} sort={t.sortOrder} />
                      <CheckField name="active" label="Given this season" checked={t.active} hint="Untick to retire it." />
                      <FormFooter className="mt-0">
                        <SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton>
                      </FormFooter>
                    </StateForm>
                    <form action={deleteAwardType.bind(null, slug, t.id)} className="mt-3">
                      <SubmitButton size="xs" variant="danger" icon={<Trash2 className="size-3.5" />} confirm={`Delete ${t.name} and every winner it had? To keep past winners, retire it instead.`}>Delete</SubmitButton>
                    </form>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="min-w-0 self-start">
          <CardHeader title="Add an award" />
          <CardBody>
            <StateForm action={createAwardType.bind(null, slug)} className="grid gap-4" fieldPrefix="new-">
              <TypeFields sort={sort} />
              <FormFooter className="mt-0">
                <SubmitButton pendingText="Adding…">Add the award</SubmitButton>
              </FormFooter>
            </StateForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
