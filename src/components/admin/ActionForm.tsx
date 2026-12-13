'use client';
// A form for a server action that answers with FormState (useActionState): the whole-form error
// shows at the top, each field's error under its field, and what was typed is put back after a
// failed save (React resets a form once its action finishes).
import { createContext, use, useActionState, useEffect, useRef, type ReactNode } from 'react';
import { Notice } from '@/components/ui/Notice';
import type { FormState } from '@/lib/forms';
import { cx } from '@/lib/cx';

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

const StateContext = createContext<FormState>({});

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const isControl = (el: Element): el is Control =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

export function ActionForm({ action, children, className, id, 'aria-label': ariaLabel }: {
  action: Action;
  children: ReactNode;
  className?: string;
  id?: string;
  'aria-label'?: string;
}) {
  const [state, formAction] = useActionState(action, {});
  const ref = useRef<HTMLFormElement>(null);
  const typed = useRef<[string, string][] | null>(null);

  useEffect(() => {
    const form = ref.current;
    if (!form || state.ok !== false) return;
    const entries = typed.current ?? [];
    const byName = new Map<string, string[]>();
    for (const [k, v] of entries) byName.set(k, [...(byName.get(k) ?? []), v]);
    let first: Control | null = null;
    for (const el of Array.from(form.elements)) {
      if (!isControl(el) || !el.name) continue;
      const bad = !!state.fieldErrors?.[el.name];
      if (bad) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute('aria-invalid');
      if (bad && !first) first = el;
      if (el instanceof HTMLInputElement && ['hidden', 'file', 'submit', 'button', 'password'].includes(el.type)) continue;
      const vals = byName.get(el.name) ?? [];
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        const on = vals.includes(el.value);
        if (el.checked !== on) {
          el.checked = on;
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (el instanceof HTMLSelectElement && el.multiple) {
        for (const o of Array.from(el.options)) o.selected = vals.includes(o.value);
      } else if (vals.length) {
        el.value = vals[0];
      }
    }
    first?.focus();
  }, [state]);

  return (
    <StateContext value={state}>
      <form
        ref={ref}
        id={id}
        aria-label={ariaLabel}
        action={formAction}
        className={className}
        noValidate={false}
        onSubmit={e => {
          typed.current = [...new FormData(e.currentTarget).entries()]
            .filter((x): x is [string, string] => typeof x[1] === 'string');
        }}
      >
        {state.error && state.ok === false && <Notice tone="danger" className="mb-5">{state.error}</Notice>}
        {children}
      </form>
    </StateContext>
  );
}

/** The error for one field (or its hint when there is none). */
export function FieldNote({ name, hint }: { name: string; hint?: ReactNode }) {
  const state = use(StateContext);
  const err = state.fieldErrors?.[name];
  if (err) return <p id={`${name}-error`} className="mt-1.5 text-xs font-medium text-red-600">{err}</p>;
  return hint ? <p className="mt-1.5 text-xs text-slate-500">{hint}</p> : null;
}

/** A labelled field inside an ActionForm. */
export function FormField({ name, label, hint, htmlFor, className, children }: {
  name: string;
  label?: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      {label && <label htmlFor={htmlFor ?? name} className="mb-1.5 block text-sm font-medium text-slate-800">{label}</label>}
      {children}
      <FieldNote name={name} hint={hint} />
    </div>
  );
}

/** A group of choices inside an ActionForm (radios, checkboxes). */
export function FormFieldset({ name, legend, hint, className, children }: {
  name: string;
  legend: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className={className}>
      <legend className="mb-1.5 block text-sm font-medium text-slate-800">{legend}</legend>
      {children}
      <FieldNote name={name} hint={hint} />
    </fieldset>
  );
}

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

/**
 * An address field (lowercase letters, digits and dashes) that follows another field (the name)
 * until someone types in it.
 */
export function SlugInput({ name, source, defaultValue, prefix, className, ...rest }: {
  name: string;
  source: string;
  defaultValue?: string;
  prefix?: string;
  className?: string;
  required?: boolean;
  maxLength?: number;
  id?: string;
  'aria-describedby'?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const touched = useRef(!!defaultValue);
  useEffect(() => {
    const input = ref.current;
    const from = input?.form?.elements.namedItem(source);
    if (!input || !(from instanceof HTMLInputElement)) return;
    const follow = () => {
      if (!touched.current) input.value = slugify(from.value);
    };
    from.addEventListener('input', follow);
    return () => from.removeEventListener('input', follow);
  }, [source]);
  return (
    <div className={cx('flex h-10 overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20 has-[[aria-invalid=true]]:border-red-500', className)}>
      {prefix && <span className="flex shrink-0 items-center border-r border-slate-200 bg-slate-50 px-3 text-sm text-slate-500">{prefix}</span>}
      <input
        ref={ref}
        name={name}
        defaultValue={defaultValue}
        autoComplete="off"
        spellCheck={false}
        pattern="[a-z0-9](?:[a-z0-9\-]*[a-z0-9])?"
        onInput={e => {
          touched.current = true;
          const el = e.currentTarget;
          const clean = el.value.toLowerCase().replace(/[^a-z0-9-]/g, '-');
          if (clean !== el.value) el.value = clean;
        }}
        className="min-w-0 flex-1 bg-transparent px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
        id={rest.id ?? name}
        required={rest.required}
        maxLength={rest.maxLength ?? 60}
        aria-describedby={rest['aria-describedby']}
      />
    </div>
  );
}
