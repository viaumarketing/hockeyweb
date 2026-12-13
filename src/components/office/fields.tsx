'use client';
// Fields for an <ActionForm>: each shows its label, hint and error, and keeps what was typed when
// the action sends the form back with an error.
import { useId, type ComponentProps, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Field';
import { useFormValues } from './ActionForm';

type Common = { name: string; label?: ReactNode; hint?: ReactNode; className?: string };

function useField(name: string, defaultValue?: string | number | null) {
  const s = useFormValues();
  const id = useId();
  const error = s.fieldErrors?.[name];
  const typed = s.values && name in s.values ? s.values[name] : undefined;
  return { id, error, value: typed ?? (defaultValue == null ? '' : String(defaultValue)) };
}

export function TextField({ name, label, hint, className, defaultValue, ...rest }: Common & Omit<ComponentProps<'input'>, 'name' | 'defaultValue'> & { defaultValue?: string | number | null }) {
  const f = useField(name, defaultValue);
  return (
    <Field label={label} htmlFor={f.id} hint={hint} error={f.error} className={className}>
      <Input
        id={f.id}
        name={name}
        defaultValue={f.value}
        key={f.value}
        aria-invalid={f.error ? true : undefined}
        {...rest}
      />
    </Field>
  );
}

export function TextAreaField({ name, label, hint, className, defaultValue, ...rest }: Common & Omit<ComponentProps<'textarea'>, 'name' | 'defaultValue'> & { defaultValue?: string | null }) {
  const f = useField(name, defaultValue);
  return (
    <Field label={label} htmlFor={f.id} hint={hint} error={f.error} className={className}>
      <Textarea id={f.id} name={name} defaultValue={f.value} key={f.value} aria-invalid={f.error ? true : undefined} {...rest} />
    </Field>
  );
}

export function SelectField({ name, label, hint, className, defaultValue, children, ...rest }: Common & Omit<ComponentProps<'select'>, 'name' | 'defaultValue'> & { defaultValue?: string | number | null }) {
  const f = useField(name, defaultValue);
  return (
    <Field label={label} htmlFor={f.id} hint={hint} error={f.error} className={className}>
      <Select id={f.id} name={name} defaultValue={f.value} key={f.value} aria-invalid={f.error ? true : undefined} {...rest}>
        {children}
      </Select>
    </Field>
  );
}

export function CheckField({ name, label, hint, className, defaultChecked, value = 'on', ...rest }: Common & Omit<ComponentProps<'input'>, 'name' | 'type'> & { label: ReactNode }) {
  const s = useFormValues();
  const checked = s.values ? s.values[name] === value : !!defaultChecked;
  const error = s.fieldErrors?.[name];
  return (
    <div className={className}>
      <Checkbox name={name} value={value} label={label} hint={hint} defaultChecked={checked} key={String(checked)} {...rest} />
      {error && <p className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

/** A radio button that stays picked when the action sends the form back. */
export function RadioField({ name, value, label, defaultChecked, className }: { name: string; value: string; label: ReactNode; defaultChecked?: boolean; className?: string }) {
  const s = useFormValues();
  const checked = s.values && name in s.values ? s.values[name] === value : !!defaultChecked;
  return (
    <label className={className ?? 'flex cursor-pointer items-center gap-2 text-sm'}>
      <input type="radio" name={name} value={value} defaultChecked={checked} key={String(checked)} className="accent-[var(--brand)]" />
      {label}
    </label>
  );
}

/**
 * Warnings the action wants confirmed (state.data.confirm): the list, and a box to tick to save
 * anyway. The action reads the box as `force`.
 */
export function ConfirmWarnings({ label = 'Save it anyway' }: { label?: string }) {
  const s = useFormValues();
  const list = (s.data as { confirm?: string[] } | undefined)?.confirm;
  if (!list?.length) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4" aria-hidden /> Check before saving</p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-6">
        {list.map(w => <li key={w}>{w}</li>)}
      </ul>
      <label className="mt-2.5 flex items-center gap-2 font-medium">
        <input type="checkbox" name="force" value="1" className="size-4 accent-[var(--brand)]" /> {label}
      </label>
    </div>
  );
}
