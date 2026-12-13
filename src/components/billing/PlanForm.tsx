// A league plan's form in the console: its name and price, what it includes, its limit and its
// selling points, and whether it's on sale.
import Link from 'next/link';
import { ActionForm, FormField, FormFieldset, SlugInput } from '@/components/admin/ActionForm';
import { ChoiceCard } from '@/components/commerce/PackageForm';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { PlanRow } from '@/lib/billing/plans';
import { PLAN_FEATURES } from '@/lib/billing/rules';
import type { FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';

const section = 'card space-y-5 p-5';
const heading = 'font-display text-lg font-bold uppercase tracking-wide text-slate-900';

export function PlanForm({ plan, action, currency, leagues = 0 }: {
  plan: PlanRow | null;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  currency: string;
  /** leagues on this plan (a price change applies at their next renewal) */
  leagues?: number;
}) {
  return (
    <ActionForm action={action} className="max-w-3xl space-y-6" aria-label={plan ? `Edit ${plan.name}` : 'New plan'}>
      <section className={section} aria-labelledby="p-plan">
        <h2 id="p-plan" className={heading}>The plan</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField name="name" label="Name">
            <Input id="name" name="name" required maxLength={60} defaultValue={plan?.name} placeholder="Club" />
          </FormField>
          <FormField name="slug" label="Address" hint="For its sign-up link: /join?plan=…">
            <SlugInput name="slug" source="name" defaultValue={plan?.slug} required maxLength={60} />
          </FormField>
        </div>
        <FormField name="tagline" label="Tagline" hint="One line under the name.">
          <Input id="tagline" name="tagline" maxLength={160} defaultValue={plan?.tagline ?? ''} placeholder="Everything a league needs to run its season" />
        </FormField>
        <FormField name="description" label="Notes" hint="For the console only.">
          <Textarea id="description" name="description" rows={2} maxLength={4000} defaultValue={plan?.description ?? ''} />
        </FormField>
      </section>

      <section className={section} aria-labelledby="p-price">
        <h2 id="p-price" className={heading}>Price</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <FormField name="amount" label="Yearly price" hint={leagues ? `The ${leagues} ${leagues === 1 ? 'league' : 'leagues'} on it keep their price; new sign-ups pay the new one.` : undefined}>
            <Input id="amount" name="amount" required inputMode="decimal" defaultValue={plan ? (plan.amount / 100).toFixed(2) : ''} placeholder="1200.00" className="tabular-nums" />
          </FormField>
          <FormField name="currency" label="Currency">
            <Select id="currency" name="currency" defaultValue={plan?.currency ?? currency} className="uppercase">
              {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
            </Select>
          </FormField>
          <FormField name="trialDays" label="Free days" hint="A first trial, once per league. Empty for none.">
            <Input id="trialDays" name="trialDays" type="number" min={1} max={90} defaultValue={plan?.trialDays ?? ''} className="tabular-nums" />
          </FormField>
        </div>
      </section>

      <section className={section} aria-labelledby="p-includes">
        <h2 id="p-includes" className={heading}>What it includes</h2>
        <p className="-mt-2 text-sm text-slate-600">Every plan has the league site, scores, stats and standings, the scoring console, the office and team managers.</p>
        <FormFieldset name="features" legend="Extras">
          <div className="grid gap-2 sm:grid-cols-2">
            {PLAN_FEATURES.map(f => (
              <ChoiceCard key={f.key} type="checkbox" name="features" value={f.key} defaultChecked={plan ? plan.features.includes(f.key) : f.key !== 'ai_recaps'} title={f.label} detail={f.detail} />
            ))}
          </div>
        </FormFieldset>
        <FormField name="maxTeams" label="Team limit" hint="Active teams the league may have. Empty for no limit.">
          <Input id="maxTeams" name="maxTeams" type="number" min={2} max={500} defaultValue={plan?.maxTeams ?? ''} className="w-32 tabular-nums" />
        </FormField>
        <FormField name="highlights" label="Selling points" hint="One per line, shown on the plan's card.">
          <Textarea id="highlights" name="highlights" rows={4} maxLength={2000} defaultValue={plan?.highlights.join('\n') ?? ''} placeholder={'Unlimited games and players\nHelp by email within a day'} />
        </FormField>
      </section>

      <section className={section} aria-labelledby="p-sale">
        <h2 id="p-sale" className={heading}>On sale</h2>
        <FormFieldset name="status" legend="Status">
          <div className="grid gap-2 sm:grid-cols-3">
            <ChoiceCard name="status" value="draft" defaultChecked={!plan || plan.status === 'draft'} title="Draft" detail="Not offered yet" />
            <ChoiceCard name="status" value="active" defaultChecked={plan?.status === 'active'} title="On sale" detail="Leagues can sign up for it" />
            <ChoiceCard name="status" value="archived" defaultChecked={plan?.status === 'archived'} title="Archived" detail="No new leagues; current ones keep it" />
          </div>
        </FormFieldset>
        <FormFieldset name="visibility" legend="Where it's offered">
          <div className="grid gap-2 sm:grid-cols-2">
            <ChoiceCard name="visibility" value="public" defaultChecked={!plan || plan.visibility === 'public'} title="On the pricing page" />
            <ChoiceCard name="visibility" value="unlisted" defaultChecked={plan?.visibility === 'unlisted'} title="By its link only" detail="For a special offer" />
          </div>
        </FormFieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField name="highlight" label="Ribbon" hint="A word on its card: “Most popular”. Empty for none.">
            <Input id="highlight" name="highlight" maxLength={30} defaultValue={plan?.highlight ?? ''} />
          </FormField>
          <FormField name="sortOrder" label="Order" hint="Lower comes first; then by price.">
            <Input id="sortOrder" name="sortOrder" type="number" min={0} max={999} defaultValue={plan?.sortOrder ?? 0} className="w-24 tabular-nums" />
          </FormField>
        </div>
      </section>

      <div className="flex items-center justify-end gap-2">
        <Link href="/admin/plans" className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100">Cancel</Link>
        <SubmitButton pendingText="Saving…">{plan ? 'Save plan' : 'Create plan'}</SubmitButton>
      </div>
    </ActionForm>
  );
}
