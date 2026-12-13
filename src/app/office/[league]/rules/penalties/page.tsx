import type { Metadata } from 'next';
import { asc, eq } from 'drizzle-orm';
import { ArrowRight, Link2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { BareCheck, BareInput, BareSelect, CheckField, SelectField, StateForm, TextField } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { penaltyClasses, penaltyLinks, penaltyTypes } from '@/db/schema';
import { linkWords } from '@/lib/hockey/penalties';
import { adminOffice } from '@/lib/people/context';
import { penaltyUsage } from '@/lib/people/penalties';
import { deleteClass, deleteLink, deleteType, restoreStandardPenalties, saveClass, saveLink, saveType } from '../actions';
import { rulesTabs } from '../tabs';

export const metadata: Metadata = { title: 'Penalties' };

const called = (n: number) => (n ? `Called ${n.toLocaleString()} time${n === 1 ? '' : 's'}` : 'Never called');

export default async function PenaltiesPage({ params }: PageProps<'/office/[league]/rules/penalties'>) {
  const o = await adminOffice((await params).league);
  const slug = o.league.slug;
  const [classes, types, links] = await Promise.all([
    db.select().from(penaltyClasses).where(eq(penaltyClasses.leagueId, o.league.id)).orderBy(asc(penaltyClasses.minutes), asc(penaltyClasses.id)),
    db.select().from(penaltyTypes).where(eq(penaltyTypes.leagueId, o.league.id)).orderBy(asc(penaltyTypes.name)),
    db.select().from(penaltyLinks).where(eq(penaltyLinks.leagueId, o.league.id)).orderBy(asc(penaltyLinks.id)),
  ]);
  const cls = (id: number) => classes.find(c => c.id === id);
  const typ = (id: number) => types.find(t => t.id === id);
  // the usual example, ready to add while the league has none: a fighting major comes with a game misconduct
  const byName = (list: { id: number; name: string }[], name: string) => (links.length ? '' : list.find(x => x.name.toLowerCase() === name)?.id ?? '');
  const suggest = { typeId: byName(types, 'fighting'), classId: byName(classes, 'major'), addClassId: byName(classes, 'game misconduct') };
  const usage = await penaltyUsage(o.league.id, classes.map(c => c.id));
  const classOptions = classes.map(c => ({ value: c.id, label: `${c.name}, ${c.minutes} min${c.active ? '' : ' (off)'}` }));

  return (
    <>
      <PageHeader title="Rules & standings" subtitle="The penalty lengths and infractions scorekeepers pick from. Marking one for review sends every penalty of it to the discipline review list." />
      <SectionTabs tabs={rulesTabs(o.base)} active="penalties" />

      <div className="space-y-6">
        <Card>
          <CardHeader
            title="Penalty lengths"
            subtitle="Minor, major, misconduct… A length that gives a power play puts the other team on the power play."
            action={
              <form action={restoreStandardPenalties.bind(null, slug)}>
                <SubmitButton variant="secondary" size="sm" icon={<RotateCcw className="size-4" />} pendingText="Adding…">Add missing standard ones</SubmitButton>
              </form>
            }
          />
          {classes.length === 0 ? (
            <CardBody><Empty title="No penalty lengths">Add the lengths your league uses, or the standard ones.</Empty></CardBody>
          ) : (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {classes.map(c => {
                const n = usage.classes.get(c.id) || 0;
                return (
                  <li key={c.id} className={`px-4 py-3 sm:px-6 ${c.active ? '' : 'bg-slate-50/70'}`}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <StateForm action={saveClass.bind(null, slug, c.id)} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
                        <BareInput name="name" label="Name" value={c.name} maxLength={40} className="w-full sm:w-44" />
                        <span className="inline-flex items-center gap-2 text-sm text-slate-600">
                          <BareInput name="minutes" label="Minutes" type="number" inputMode="numeric" min={0} max={60} value={c.minutes} className="w-20" /> min
                        </span>
                        <BareCheck name="powerPlay" label="Power play" checked={c.powerPlay} />
                        <BareCheck name="review" label="Review" checked={c.review} />
                        <BareCheck name="active" label="In use" checked={c.active} />
                        <SubmitButton variant="secondary" size="sm" pendingText="Saving…">Save</SubmitButton>
                      </StateForm>
                      <span className="text-xs text-slate-500">{called(n)}</span>
                      {n === 0 && (
                        <form action={deleteClass.bind(null, slug, c.id)}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Delete ${c.name}`} confirm={`Delete the length “${c.name}”?`} icon={<Trash2 className="size-4" />} />
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <CardBody className="border-t border-slate-100 bg-slate-50/50">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Add a length</h3>
            <StateForm action={saveClass.bind(null, slug, null)} className="grid gap-4 sm:grid-cols-[1fr_8rem] lg:grid-cols-[1fr_8rem_auto_auto_auto] lg:items-end">
              <TextField name="name" label="Name" maxLength={40} placeholder="Double minor" />
              <TextField name="minutes" label="Minutes" type="number" inputMode="numeric" min={0} max={60} value={2} />
              <CheckField name="powerPlay" label="Power play" checked className="lg:pb-2.5" />
              <CheckField name="review" label="Review" className="lg:pb-2.5" />
              <SubmitButton variant="secondary" icon={<Plus className="size-4" />} pendingText="Adding…">Add length</SubmitButton>
            </StateForm>
          </CardBody>
        </Card>

        <Card>
          <div id="infractions" className="scroll-mt-6" />
          <CardHeader title="Infractions" subtitle="What the scorekeeper picks from. The usual length is filled in when an infraction is picked; the scorekeeper can change it." />
          {types.length === 0 ? (
            <CardBody><Empty title="No infractions">Add the infractions your league calls, or the standard ones.</Empty></CardBody>
          ) : (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {types.map(t => {
                const n = usage.types.get(t.name.toLowerCase()) || 0;
                return (
                  <li key={t.id} className={`px-4 py-3 sm:px-6 ${t.active ? '' : 'bg-slate-50/70'}`}>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <StateForm action={saveType.bind(null, slug, t.id)} className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
                        <BareInput name="name" label="Infraction" value={t.name} maxLength={80} className="w-full sm:w-56" />
                        <BareSelect name="classId" label="Usual length" value={t.classId} className="w-full sm:w-60">
                          <option value="">No usual length</option>
                          {classOptions.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </BareSelect>
                        <BareCheck name="review" label="Review" checked={t.review} />
                        <BareCheck name="active" label="In use" checked={t.active} />
                        <SubmitButton variant="secondary" size="sm" pendingText="Saving…">Save</SubmitButton>
                      </StateForm>
                      <span className="text-xs text-slate-500">{called(n)}</span>
                      {n === 0 && (
                        <form action={deleteType.bind(null, slug, t.id)}>
                          <SubmitButton variant="ghost" size="sm" aria-label={`Delete ${t.name}`} confirm={`Delete “${t.name}”?`} icon={<Trash2 className="size-4" />} />
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <CardBody className="border-t border-slate-100 bg-slate-50/50">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Add an infraction</h3>
            <StateForm action={saveType.bind(null, slug, null)} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_14rem_auto_auto] lg:items-end">
              <TextField name="name" label="Infraction" maxLength={80} placeholder="Head contact" />
              <SelectField name="classId" label="Usual length" value={classes.find(c => c.powerPlay && c.active)?.id ?? ''}>
                <option value="">No usual length</option>
                {classOptions.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </SelectField>
              <CheckField name="review" label="Review" className="lg:pb-2.5" />
              <SubmitButton variant="secondary" icon={<Plus className="size-4" />} pendingText="Adding…">Add infraction</SubmitButton>
            </StateForm>
          </CardBody>
        </Card>

        <Card>
          <div id="links" className="scroll-mt-6" />
          <CardHeader
            title="Penalties that come together"
            subtitle="When the scorekeeper records the first penalty, the console adds the second one with it, ticked: a fighting major’s game misconduct, for example. The scorekeeper unticks it when the referee didn’t call it. Each one counts as a penalty of its own."
          />
          {links.length === 0 ? (
            <CardBody><Empty icon={<Link2 />} title="No penalties come together yet">Connect a fighting major to a game misconduct, for example.</Empty></CardBody>
          ) : (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {links.map(l => {
                const w = linkWords(l, cls, typ);
                return (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm sm:px-6">
                    <span className="font-medium text-slate-900">{w.when}</span>
                    <span className="inline-flex items-center gap-1.5 text-slate-500"><ArrowRight className="size-4" aria-hidden /> also gives</span>
                    <span className="font-medium text-slate-900">{w.gives}</span>
                    <form action={deleteLink.bind(null, slug, l.id)} className="ml-auto">
                      <SubmitButton variant="ghost" size="sm" aria-label={`Stop: ${w.when} also gives ${w.gives}`} confirm={`Stop adding ${w.gives} with ${w.when}? Penalties already on game sheets stay.`} icon={<Trash2 className="size-4" />} />
                    </form>
                  </li>
                );
              })}
            </ul>
          )}
          <CardBody className="border-t border-slate-100 bg-slate-50/50">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">Connect two penalties</h3>
            {classes.length === 0 ? (
              <p className="text-sm text-slate-600">Add the league’s penalty lengths first.</p>
            ) : (
              <StateForm action={saveLink.bind(null, slug)} className="grid gap-4 sm:grid-cols-2">
                <SelectField name="typeId" label="When this infraction" value={suggest.typeId}>
                  <option value="">Any infraction</option>
                  {types.map(t => <option key={t.id} value={t.id}>{t.name}{t.active ? '' : ' (off)'}</option>)}
                </SelectField>
                <SelectField name="classId" label="Is called as" value={suggest.classId}>
                  <option value="">Any length</option>
                  {classOptions.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </SelectField>
                <SelectField name="addClassId" label="It also gives" value={suggest.addClassId}>
                  <option value="">Pick a length</option>
                  {classOptions.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </SelectField>
                <SelectField name="addTypeId" label="For" value="">
                  <option value="">The same infraction</option>
                  {types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </SelectField>
                <div className="sm:col-span-2">
                  <SubmitButton variant="secondary" icon={<Link2 className="size-4" />} pendingText="Connecting…">Connect</SubmitButton>
                </div>
              </StateForm>
            )}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
