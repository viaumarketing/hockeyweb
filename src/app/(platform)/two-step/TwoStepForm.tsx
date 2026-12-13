'use client';
import { KeyRound, Smartphone } from 'lucide-react';
import { useActionState, useState } from 'react';
import { Field, Input } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { twoStepAction } from './actions';

export function TwoStepForm({ next }: { next: string }) {
  const [state, action] = useActionState<FormState, FormData>(twoStepAction, {});
  const [mode, setMode] = useState<'app' | 'backup'>(state.values?.mode === 'backup' ? 'backup' : 'app');
  const backup = mode === 'backup';
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <input type="hidden" name="mode" value={mode} />
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {backup ? (
        <Field label="Backup code" htmlFor="code" hint="One of the codes you saved when you set up two-step sign-in, like abcde-23456. Each works once.">
          <Input key="backup" id="code" name="code" autoComplete="off" autoCapitalize="none" spellCheck={false} required autoFocus
            maxLength={20} className="font-mono text-lg tracking-wider" placeholder="xxxxx-xxxxx" />
        </Field>
      ) : (
        <Field label="Code from your authenticator app" htmlFor="code" hint="Open the app on your phone and type the 6-digit code it shows for this site.">
          <Input key="app" id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus
            maxLength={7} className="text-center font-mono text-2xl tracking-[0.35em]" placeholder="000000" />
        </Field>
      )}
      <SubmitButton className="w-full" size="lg" pendingText="Checking…">Continue</SubmitButton>
      <button type="button" onClick={() => setMode(backup ? 'app' : 'backup')}
        className="mx-auto flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 hover:underline">
        {backup ? <><Smartphone className="size-4" aria-hidden /> Use the code from my app</> : <><KeyRound className="size-4" aria-hidden /> I don&apos;t have my phone: use a backup code</>}
      </button>
    </form>
  );
}
