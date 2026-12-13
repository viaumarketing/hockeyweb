// The promo code editor (the platform console).
import Link from 'next/link';
import { ActionForm, FieldNote, FormField, FormFieldset } from '@/components/admin/ActionForm';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { CatalogPackage } from '@/lib/commerce/catalog';
import type { PromoRow } from '@/lib/commerce/promos';
import { localParts } from '@/lib/dates';
import type { FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';
import { ChoiceCard } from './PackageForm';

const heading = 'font-display text-lg font-bold uppercase tracking-wide text-slate-900';

export function PromoForm({ action, promo, packages, tz, defaultCurrency }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  promo?: PromoRow | null;
  packages: CatalogPackage[];
  tz: string;
  defaultCurrency: string;
}) {
  const type = promo?.amountOff ? 'amount' : 'percent';
  const duration = promo?.duration ?? 'once';
  // the code ends at the end of this day (it's saved as the next midnight)
  const expires = promo?.expiresAt ? localParts(new Date(promo.expiresAt.getTime() - 1), tz).date : '';
  const chosen = new Set(promo?.packageIds ?? []);
  return (
    <ActionForm action={action} className="max-w-3xl" aria-label={promo ? `Edit ${promo.code}` : 'New promo code'}>
      <div className="group/promo space-y-6">
        <section className="card space-y-5 p-5" aria-labelledby="pc-code">
          <h2 id="pc-code" className={heading}>The code</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="code" label="Code" hint="What buyers type. 3 to 40 letters, digits, dashes or underscores.">
              <Input id="code" name="code" required maxLength={40} defaultValue={promo?.code ?? ''} placeholder="PLAYOFFS25" className="font-mono uppercase" autoComplete="off" spellCheck={false} />
            </FormField>
            <FormField name="description" label="What it's for" hint="Only the platform team sees this.">
              <Textarea id="description" name="description" rows={1} maxLength={200} defaultValue={promo?.description ?? ''} className="min-h-10" />
            </FormField>
          </div>
        </section>

        <section className="card space-y-5 p-5" aria-labelledby="pc-off">
          <h2 id="pc-off" className={heading}>The discount</h2>
          <FormFieldset name="type" legend="Take off">
            <div className="grid gap-2 sm:grid-cols-2">
              <ChoiceCard name="type" value="percent" inputClassName="pc-pct" defaultChecked={type === 'percent'} title="A percentage" detail="20% off" />
              <ChoiceCard name="type" value="amount" inputClassName="pc-amt" defaultChecked={type === 'amount'} title="An amount" detail="$5.00 off" />
            </div>
          </FormFieldset>
          <div className="group-has-[.pc-amt:checked]/promo:hidden">
            <label htmlFor="percentOff" className="mb-1.5 block text-sm font-medium text-slate-800">Percentage off</label>
            <div className="flex items-center gap-2">
              <Input id="percentOff" name="percentOff" type="number" min={1} max={100} defaultValue={promo?.percentOff ?? ''} className="w-24 tabular-nums" />
              <span className="text-sm text-slate-500">%</span>
            </div>
            <FieldNote name="percentOff" />
          </div>
          <div className="hidden grid-cols-[10rem_7rem] gap-3 group-has-[.pc-amt:checked]/promo:grid">
            <div>
              <label htmlFor="amountOff" className="mb-1.5 block text-sm font-medium text-slate-800">Amount off</label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">$</span>
                <Input id="amountOff" name="amountOff" inputMode="decimal" defaultValue={promo?.amountOff ? (promo.amountOff / 100).toFixed(2) : ''} className="pl-7 tabular-nums" />
              </div>
              <FieldNote name="amountOff" />
            </div>
            <div>
              <label htmlFor="currency" className="mb-1.5 block text-sm font-medium text-slate-800">Currency</label>
              <Select id="currency" name="currency" defaultValue={promo?.currency ?? defaultCurrency} className="uppercase">
                {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
              </Select>
            </div>
          </div>
          <FormFieldset name="duration" legend="On a subscription, it lasts" hint="On a pass or a game, it comes off the one payment.">
            <div className="grid gap-2 sm:grid-cols-3">
              <ChoiceCard name="duration" value="once" defaultChecked={duration === 'once'} title="The first payment" />
              <ChoiceCard name="duration" value="repeating" inputClassName="pc-rep" defaultChecked={duration === 'repeating'} title="Some months" />
              <ChoiceCard name="duration" value="forever" defaultChecked={duration === 'forever'} title="Every payment" />
            </div>
          </FormFieldset>
          <div className="hidden group-has-[.pc-rep:checked]/promo:block">
            <label htmlFor="durationMonths" className="mb-1.5 block text-sm font-medium text-slate-800">For how many months</label>
            <Input id="durationMonths" name="durationMonths" type="number" min={1} max={36} defaultValue={promo?.durationMonths ?? 3} className="w-24 tabular-nums" />
            <FieldNote name="durationMonths" />
          </div>
        </section>

        <section className="card space-y-5 p-5" aria-labelledby="pc-limits">
          <h2 id="pc-limits" className={heading}>Where and how often</h2>
          <FormFieldset name="packageIds" legend="Packages" hint="Tick none and it works on every package.">
            {packages.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {packages.map(p => (
                  <Checkbox key={p.id} name="packageIds" value={p.id} defaultChecked={chosen.has(p.id)}
                    label={p.name} hint={p.ownerLeagueId ? `${p.leagues[0]?.shortName || p.leagues[0]?.name || 'League'} package` : p.status === 'active' ? undefined : p.status}
                    className="rounded-xl border border-slate-200 bg-white p-3 has-[:checked]:border-brand" />
                ))}
              </div>
            ) : <p className="text-sm text-slate-500">No packages yet: the code will work on every package.</p>}
          </FormFieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="maxRedemptions" label="Uses allowed" hint="Leave it empty for no limit.">
              <Input id="maxRedemptions" name="maxRedemptions" type="number" min={1} defaultValue={promo?.maxRedemptions ?? ''} className="w-32 tabular-nums" />
            </FormField>
            <FormField name="expiresOn" label="Last day" hint="It works until the end of that day. Empty: no end.">
              <Input id="expiresOn" name="expiresOn" type="date" defaultValue={expires} className="w-44" />
            </FormField>
          </div>
          <Checkbox name="active" defaultChecked={promo?.active ?? true} label="Buyers can use it" hint="Switch it off to stop new uses; people already using it keep their discount." />
        </section>

        <div className="flex items-center justify-end gap-2">
          <Link href="/admin/promo-codes" className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</Link>
          <SubmitButton pendingText="Saving…">{promo ? 'Save code' : 'Create code'}</SubmitButton>
        </div>
      </div>
    </ActionForm>
  );
}
