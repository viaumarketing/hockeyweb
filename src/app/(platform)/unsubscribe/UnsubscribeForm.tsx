'use client';
import { BellOff, CheckCircle2 } from 'lucide-react';
import { useActionState } from 'react';
import { AuthNotice } from '@/components/account/AuthShell';
import { ButtonLink } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { unsubscribeAction } from './actions';

export function UnsubscribeForm({ token, allToken, name, email }: { token: string; allToken: string | null; name: string; email: string }) {
  const [state, action] = useActionState<FormState, FormData>(unsubscribeAction, {});
  if (state.ok) {
    return (
      <AuthNotice icon={<CheckCircle2 />} title="Done" action={<ButtonLink href="/account/following#alerts" variant="secondary" className="w-full">Choose my emails</ButtonLink>}>
        <p>{state.message}</p>
        <p>You can turn alert emails back on, and pick which ones you get, in your account.</p>
      </AuthNotice>
    );
  }
  return (
    <div>
      <AuthNotice icon={<BellOff />} title={`Stop ${name}?`}>
        <p>For <strong className="text-slate-800">{email}</strong>. Other emails, like receipts and sign-in links, still arrive.</p>
      </AuthNotice>
      {state.error && <Notice tone="danger" className="mt-4">{state.error}</Notice>}
      <form action={action} className="mt-6">
        <input type="hidden" name="token" value={token} />
        <SubmitButton className="w-full" size="lg" variant="accent" pendingText="Stopping…">Stop {name}</SubmitButton>
      </form>
      {allToken && (
        <form action={action} className="mt-2">
          <input type="hidden" name="token" value={allToken} />
          <SubmitButton className="w-full" variant="ghost" pendingText="Stopping…">Stop all alert emails</SubmitButton>
        </form>
      )}
    </div>
  );
}
