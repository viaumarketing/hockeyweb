// The package editor: the platform console's packages and each league's own.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ActionForm, FormField, FormFieldset, SlugInput } from '@/components/admin/ActionForm';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Input, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { FEATURES, type CatalogPackage, type LeagueLite } from '@/lib/commerce/catalog';
import type { FormState } from '@/lib/forms';

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

/** A radio or checkbox drawn as a card that lights up when chosen. */
export function ChoiceCard({ type = 'radio', name, value, defaultChecked, title, detail, className, inputClassName }: {
  type?: 'radio' | 'checkbox';
  name: string;
  value: string;
  defaultChecked?: boolean;
  title: ReactNode;
  detail?: ReactNode;
  className?: string;
  inputClassName?: string;
}) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 transition-colors hover:border-slate-300 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/30 ${className ?? ''}`}>
      <input type={type} name={name} value={value} defaultChecked={defaultChecked} className={`mt-0.5 size-4 shrink-0 accent-[var(--brand)] ${inputClassName ?? ''}`} />
      <span className="min-w-0 text-sm">
        <span className="block font-semibold text-slate-900">{title}</span>
        {detail && <span className="mt-0.5 block text-slate-500">{detail}</span>}
      </span>
    </label>
  );
}

export function PackageForm({ action, pkg, leagues, ownerName, cancelHref, storeHost }: {
  action: Action;
  pkg?: CatalogPackage | null;
  /** a platform package: the leagues it may cover */
  leagues?: LeagueLite[];
  /** a league's own package: that league's name */
  ownerName?: string | null;
  cancelHref: string;
  /** shown before the address: "sportnex.example/packages/" */
  storeHost: string;
}) {
  const platform = !ownerName && !pkg?.ownerLeagueId;
  const chosen = new Set(pkg?.leagues.map(l => l.id) ?? []);
  const status = pkg?.status ?? 'draft';
  return (
    <ActionForm action={action} className="space-y-6" aria-label={pkg ? `Edit ${pkg.name}` : 'New package'}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="card space-y-5 p-5" aria-labelledby="pkg-about">
          <h2 id="pkg-about" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">What it is</h2>
          <FormField name="name" label="Name">
            <Input id="name" name="name" required maxLength={80} defaultValue={pkg?.name ?? ''} placeholder={platform ? 'All-Access Pass' : `${ownerName ?? 'League'} Season Pass`} />
          </FormField>
          <FormField name="slug" label="Address" hint="Lowercase letters, digits and dashes. Changing it breaks links already shared.">
            <SlugInput name="slug" source="name" defaultValue={pkg?.slug ?? ''} prefix={storeHost} required />
          </FormField>
          <FormField name="tagline" label="Tagline" hint="One line under the name in the store.">
            <Input id="tagline" name="tagline" maxLength={140} defaultValue={pkg?.tagline ?? ''} placeholder="Every game in every league, live and on replay" />
          </FormField>
          <FormField name="description" label="Description" hint="Shown on the package's page. Separate paragraphs with a blank line.">
            <Textarea id="description" name="description" rows={5} maxLength={4000} defaultValue={pkg?.description ?? ''} />
          </FormField>
          <FormFieldset name="features" legend="What it includes">
            <div className="grid gap-2 sm:grid-cols-2">
              {FEATURES.map(x => (
                <ChoiceCard key={x.key} type="checkbox" name="features" value={x.key} title={x.label} detail={x.detail}
                  defaultChecked={pkg ? pkg.features.includes(x.key) : x.key === 'live' || x.key === 'replays'} />
              ))}
            </div>
          </FormFieldset>
        </section>

        <div className="space-y-6">
          <section className="card space-y-3 p-5" aria-labelledby="pkg-status">
            <h2 id="pkg-status" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">In the store</h2>
            <FormFieldset name="status" legend="Status" className="space-y-2">
              <div className="space-y-2">
                <ChoiceCard name="status" value="draft" defaultChecked={status === 'draft'} title="Draft" detail="Not on sale while you set it up" />
                <ChoiceCard name="status" value="active" defaultChecked={status === 'active'} title="On sale" detail="In the store once it has a price" />
                <ChoiceCard name="status" value="archived" defaultChecked={status === 'archived'} title="Archived" detail="Not sold any more; buyers keep their access" />
              </div>
            </FormFieldset>
            <FormFieldset name="visibility" legend="Who finds it" className="pt-2">
              <div className="space-y-2">
                <ChoiceCard name="visibility" value="public" defaultChecked={(pkg?.visibility ?? 'public') === 'public'} title="Everyone" detail="Listed on the packages page" />
                <ChoiceCard name="visibility" value="unlisted" defaultChecked={pkg?.visibility === 'unlisted'} title="People with the link" detail="For a private offer: share its address" />
              </div>
            </FormFieldset>
          </section>
          <section className="card space-y-4 p-5" aria-labelledby="pkg-look">
            <h2 id="pkg-look" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">Presentation</h2>
            <FormField name="highlight" label="Ribbon" hint='A short word on its card: "Best value". Leave it empty for none.'>
              <Input id="highlight" name="highlight" maxLength={30} defaultValue={pkg?.highlight ?? ''} />
            </FormField>
            <FormField name="sortOrder" label="Order" hint="Lower numbers come first in the store.">
              <Input id="sortOrder" name="sortOrder" type="number" min={-1000} max={1000} defaultValue={pkg?.sortOrder ?? 0} className="w-28" />
            </FormField>
          </section>
        </div>
      </div>

      {platform && leagues && (
        <section className="card group/scope space-y-4 p-5" aria-labelledby="pkg-leagues">
          <div>
            <h2 id="pkg-leagues" className="font-display text-lg font-bold uppercase tracking-wide text-slate-900">Leagues it covers</h2>
            <p className="mt-0.5 text-sm text-slate-500">Buyers can watch every game of these leagues, with what the package includes.</p>
          </div>
          <FormFieldset name="scope" legend="Coverage">
            <div className="grid gap-2 sm:grid-cols-2">
              <ChoiceCard name="scope" value="all" inputClassName="scope-all" defaultChecked={pkg?.scope === 'all'} title="Every league" detail="Including leagues that join later" />
              <ChoiceCard name="scope" value="selected" defaultChecked={(pkg?.scope ?? 'selected') === 'selected'} title="Chosen leagues" detail="Only the leagues ticked below" />
            </div>
          </FormFieldset>
          <FormFieldset name="leagueIds" legend="Leagues" className="group-has-[.scope-all:checked]/scope:hidden">
            {leagues.length ? (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {leagues.map(l => (
                  <label key={l.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 bg-white p-2.5 hover:border-slate-300 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/30">
                    <input type="checkbox" name="leagueIds" value={l.id} defaultChecked={chosen.has(l.id)} className="size-4 shrink-0 accent-[var(--brand)]" />
                    <LeagueMark league={l} size={28} className="!rounded-lg !ring-0" />
                    <span className="min-w-0 text-sm">
                      <span className="block truncate font-semibold text-slate-900">{l.name}</span>
                      <span className="block truncate text-xs text-slate-500">
                        {[l.level, l.region].filter(Boolean).join(' · ') || l.abbreviation}
                        {l.status !== 'active' && <> · {l.status === 'hidden' ? 'setting up' : 'archived'}</>}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">No leagues yet. <Link href="/admin/leagues/new" className="link">Add a league</Link> first.</p>
            )}
          </FormFieldset>
        </section>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Link href={cancelHref} className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</Link>
        <SubmitButton pendingText="Saving…">{pkg ? 'Save changes' : 'Create package'}</SubmitButton>
      </div>
    </ActionForm>
  );
}
