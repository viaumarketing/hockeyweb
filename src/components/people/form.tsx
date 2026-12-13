'use client';
// Office forms that save with a server action and stay on the page: the action's answer
// (FormState) shows above the form, each field shows its own error, and what was typed is kept
// when a save is refused.
import { createContext, useActionState, useContext, type ComponentProps, type ReactNode } from 'react';
import type { FormState } from '@/lib/forms';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { cx } from '@/lib/cx';

type Action = (state: FormState, fd: FormData) => Promise<FormState>;

const StateCtx = createContext<FormState>({});
const PrefixCtx = createContext('f-');

export function useFormAnswer(): FormState {
  return useContext(StateCtx);
}

/** The id a field of this form gets: "f-name", or "<fieldPrefix>name" when a page has several forms. */
export function useFieldId(name: string): string {
  return `${useContext(PrefixCtx)}${name}`;
}

/** React sends a function action as multipart form data, so file inputs need nothing extra. */
export function StateForm({ action, children, className, id, fieldPrefix = 'f-' }: {
  action: Action;
  children: ReactNode;
  className?: string;
  id?: string;
  /** field ids start with this: give each form its own when a page has several */
  fieldPrefix?: string;
}) {
  const [state, formAction] = useActionState(action, {} as FormState);
  return (
    <StateCtx.Provider value={state}>
      <PrefixCtx.Provider value={fieldPrefix}>
        <form action={formAction} className={className} id={id} noValidate>
          {state.error && <Notice tone="danger" className="mb-4 w-full">{state.error}</Notice>}
          {state.ok && state.message && <Notice tone="success" className="mb-4 w-full">{state.message}</Notice>}
          {children}
        </form>
      </PrefixCtx.Provider>
    </StateCtx.Provider>
  );
}

/**
 * A short key for a text, so a field mounts again when the text it starts from changes. React
 * resets a form after its action: each field goes back to the value it mounted with, so fields
 * start from the saved value (or what was typed before a refused save) and mount again with it.
 */
export function keyOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}.${(h >>> 0).toString(36)}`;
}

/** The value to show: what was typed before a refused save, or the saved value. */
function useValue(name: string, saved: string | number | null | undefined): string {
  const s = useContext(StateCtx);
  if (s.values && !s.ok) return s.values[name] ?? '';
  return saved == null ? '' : String(saved);
}

type InputProps = Omit<ComponentProps<'input'>, 'name' | 'defaultValue' | 'value'>;

export function TextField({ name, label, hint, value, className, ...rest }: InputProps & {
  name: string; label: ReactNode; hint?: ReactNode; value?: string | number | null;
}) {
  const s = useContext(StateCtx);
  const err = s.fieldErrors?.[name];
  const v = useValue(name, value);
  const id = useFieldId(name);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={err} className={className}>
      <Input key={`${s.ok}-${v}`} id={id} name={name} defaultValue={v} aria-invalid={!!err || undefined} {...rest} />
    </Field>
  );
}

export function TextAreaField({ name, label, hint, value, className, rows = 4, ...rest }: Omit<ComponentProps<'textarea'>, 'name' | 'defaultValue' | 'value'> & {
  name: string; label: ReactNode; hint?: ReactNode; value?: string | null;
}) {
  const s = useContext(StateCtx);
  const err = s.fieldErrors?.[name];
  const v = useValue(name, value);
  const id = useFieldId(name);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={err} className={className}>
      <Textarea key={`${s.ok}-${keyOf(v)}`} id={id} name={name} rows={rows} defaultValue={v} aria-invalid={!!err || undefined} {...rest} />
    </Field>
  );
}

export function SelectField({ name, label, hint, value, options, className, children, ...rest }: Omit<ComponentProps<'select'>, 'name' | 'defaultValue' | 'value'> & {
  name: string; label: ReactNode; hint?: ReactNode; value?: string | number | null;
  options?: { value: string | number; label: string }[];
}) {
  const s = useContext(StateCtx);
  const err = s.fieldErrors?.[name];
  const v = useValue(name, value);
  const id = useFieldId(name);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={err} className={className}>
      <Select key={`${s.ok}-${v}`} id={id} name={name} defaultValue={v} aria-invalid={!!err || undefined} {...rest}>
        {options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        {children}
      </Select>
    </Field>
  );
}

export function CheckField({ name, label, hint, checked, className, ...rest }: Omit<ComponentProps<'input'>, 'name' | 'defaultChecked' | 'type' | 'checked'> & {
  name: string; label: ReactNode; hint?: ReactNode; checked?: boolean;
}) {
  const s = useContext(StateCtx);
  const on = s.values && !s.ok ? s.values[name] === 'on' || s.values[name] === '1' : !!checked;
  return <Checkbox key={`${s.ok}-${on}`} name={name} label={label} hint={hint} defaultChecked={on} className={className} {...rest} />;
}

/** The row of buttons at the bottom of a form. */
export function FormFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4', className)}>{children}</div>;
}

/** An input without a visible label, for rows of a list; the label is read by screen readers. */
export function BareInput({ name, label, value, className, ...rest }: InputProps & { name: string; label: string; value?: string | number | null }) {
  const s = useContext(StateCtx);
  const err = s.fieldErrors?.[name];
  const v = useValue(name, value);
  return <Input key={`${s.ok}-${v}`} name={name} defaultValue={v} aria-label={label} aria-invalid={!!err || undefined} title={err || undefined} className={className} {...rest} />;
}

export function BareSelect({ name, label, value, options, className, children, ...rest }: Omit<ComponentProps<'select'>, 'name' | 'defaultValue' | 'value'> & {
  name: string; label: string; value?: string | number | null; options?: { value: string | number; label: string }[];
}) {
  const s = useContext(StateCtx);
  const err = s.fieldErrors?.[name];
  const v = useValue(name, value);
  return (
    <Select key={`${s.ok}-${v}`} name={name} defaultValue={v} aria-label={label} aria-invalid={!!err || undefined} className={className} {...rest}>
      {options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      {children}
    </Select>
  );
}

/** A small checkbox with its label beside it, for rows of a list. */
export function BareCheck({ name, label, checked, className }: { name: string; label: ReactNode; checked?: boolean; className?: string }) {
  const s = useContext(StateCtx);
  const on = s.values && !s.ok ? s.values[name] === 'on' || s.values[name] === '1' : !!checked;
  return (
    <label className={cx('inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700', className)}>
      <input key={`${s.ok}-${on}`} type="checkbox" name={name} defaultChecked={on} className="size-4 rounded border-slate-300 accent-[var(--brand)]" />
      {label}
    </label>
  );
}
