// One price of a package: its name, terms and whether it's on sale.
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { Checkbox, Input } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { PriceRow } from '@/lib/commerce/catalog';
import type { FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';
import { PriceTerms } from './PriceTerms';

export function PriceForm({ action, price, used = 0, defaultCurrency, submitLabel }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  price?: PriceRow | null;
  /** purchases of this price */
  used?: number;
  defaultCurrency: string;
  submitLabel: string;
}) {
  const key = price ? `p${price.id}` : 'new';
  return (
    <ActionForm action={action} className="space-y-4" aria-label={price ? `Edit the ${price.label} price` : 'New price'}>
      <FormField name="label" label="Name" htmlFor={`label-${key}`} hint={'What buyers choose between: "Monthly", "Full season".'}>
        <Input id={`label-${key}`} name="label" required maxLength={60} defaultValue={price?.label ?? ''} placeholder="Monthly" />
      </FormField>
      <PriceTerms price={price ?? null} currencies={CURRENCIES} defaultCurrency={defaultCurrency} locked={used > 0} />
      <div className="flex flex-wrap items-end justify-between gap-4 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center gap-5">
          <Checkbox name="active" label="On sale" defaultChecked={price?.active ?? true} />
          <label className="flex items-center gap-2 text-sm text-slate-700">
            Order
            <Input name="sortOrder" type="number" min={-1000} max={1000} defaultValue={price?.sortOrder ?? 0} className="h-9 w-20" aria-describedby={`order-${key}`} />
            <span id={`order-${key}`} className="sr-only">Lower numbers are shown first</span>
          </label>
        </div>
        <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
