'use client';
import { MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useActionState, useState } from 'react';
import { AuthNotice } from '@/components/account/AuthShell';
import { PasswordField } from '@/components/account/PasswordField';
import { Field, Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { signupAction } from './actions';

export function SignupForm({ next, teams = [], team = null }: {
  next: string;
  /** teams to follow from the start, by league */
  teams?: { league: string; options: { id: number; label: string }[] }[];
  team?: number | null;
}) {
  const [state, action] = useActionState<FormState, FormData>(signupAction, {});
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  if (state.ok && state.message === 'check-email') {
    return (
      <AuthNotice icon={<MailCheck />} title="Check your email">
        <p>We sent a message to <strong className="text-slate-800">{state.values?.email}</strong> with what to do next.</p>
        <p>If this address already has an account, the message has a link to sign in or to choose a new password.</p>
        <p className="pt-2"><Link href="/login" className="link">Back to sign in</Link></p>
      </AuthNotice>
    );
  }
  const fe = state.fieldErrors || {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />
      {/* people don't see this field; programs filling in every field do */}
      <div aria-hidden className="absolute -left-[9999px] h-0 overflow-hidden">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      <Field label="Your name" htmlFor="name" hint="Shown on your account only." error={fe.name}>
        <Input id="name" name="name" autoComplete="name" maxLength={80} defaultValue={state.values?.name} onChange={e => setName(e.target.value)} />
      </Field>
      <Field label="Email address" htmlFor="email" error={fe.email}>
        <Input id="email" name="email" type="email" autoComplete="email" required maxLength={254} defaultValue={state.values?.email}
          aria-invalid={fe.email ? true : undefined} onChange={e => setEmail(e.target.value)} />
      </Field>
      <PasswordField error={fe.password} email={email || state.values?.email} personName={name || state.values?.name} />
      {teams.length > 0 && (
        <Field label="Your team (optional)" htmlFor="team" hint="We’ll follow it for you: its games and scores come first, and you can turn on alerts.">
          <Select id="team" name="team" defaultValue={String((state.values?.team as string | undefined) ?? team ?? '')}>
            <option value="">No team for now</option>
            {teams.map(g => (
              <optgroup key={g.league} label={g.league}>
                {g.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </optgroup>
            ))}
          </Select>
        </Field>
      )}
      <SubmitButton className="w-full" size="lg" variant="accent" pendingText="Creating your account…">Create my account</SubmitButton>
      <p className="text-center text-xs text-slate-500">Free. Follow teams in any league, get alerts, and keep your passes in one place.</p>
    </form>
  );
}
