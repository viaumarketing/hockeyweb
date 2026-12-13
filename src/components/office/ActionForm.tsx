'use client';
// An office form sent to a server action with useActionState. After an error the action's state
// comes back with a message, the fields' errors and what was typed: the fields below read them
// (useFormValues), so nothing typed is lost. On success the action redirects with a flash message.
// File inputs need nothing more: React sends the form as multipart when it has a file.
import { createContext, useActionState, useContext, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import type { FormState } from '@/lib/forms';
import { cx } from '@/lib/cx';

const Ctx = createContext<FormState>({});

/** The state of the form around this component. */
export const useFormValues = () => useContext(Ctx);

export function ActionForm({ action, children, className, id }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <form id={id} action={formAction} className={cx('space-y-5', className)} noValidate>
      {state.error && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{state.error}</span>
        </div>
      )}
      {state.message && !state.error && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{state.message}</div>
      )}
      <Ctx.Provider value={state}>{children}</Ctx.Provider>
    </form>
  );
}
