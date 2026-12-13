// Giving someone access without payment: the platform console and each league's store.
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';

export interface CompTargets { group: string; options: { value: string; label: string }[] }

export function CompForm({ action, targets, email, submitLabel = 'Give access', compact = false }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  targets: CompTargets[];
  email?: string;
  submitLabel?: string;
  compact?: boolean;
}) {
  const grid = compact ? 'space-y-4' : 'grid gap-4 sm:grid-cols-2';
  return (
    <ActionForm action={action} className="space-y-4" aria-label="Give access">
      <div className={grid}>
        <FormField name="email" label="Their email" hint="An account is made for an address that doesn't have one.">
          <Input id="email" name="email" type="email" required defaultValue={email ?? ''} placeholder="name@example.com" autoComplete="off" />
        </FormField>
        <FormField name="target" label="What they get">
          <Select id="target" name="target" required defaultValue="">
            <option value="" disabled>Choose…</option>
            {targets.map(t => t.options.length > 0 && (
              <optgroup key={t.group} label={t.group}>
                {t.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
            ))}
          </Select>
        </FormField>
        <FormField name="until" label="Until" hint="The last day. Leave it empty for no end.">
          <Input id="until" name="until" type="date" />
        </FormField>
        <FormField name="note" label="Why" hint="Kept with the sale: “Billet family”, “Media pass”.">
          <Textarea id="note" name="note" rows={1} maxLength={300} className="min-h-10" />
        </FormField>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Checkbox name="notify" defaultChecked label="Email them" hint="With a link to start watching." />
        <SubmitButton pendingText="Giving…">{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
