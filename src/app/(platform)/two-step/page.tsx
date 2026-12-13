// The second step of signing in, for accounts with two-step sign-in: the password (or an email
// link) was right, and this browser holds a session that waits for the code (10 minutes).
import { ShieldCheck } from 'lucide-react';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/account/AuthShell';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { safeNext } from '@/lib/auth/next-path';
import { getSession } from '@/lib/auth/viewer';
import { withFlash } from '@/lib/forms';
import { cancelTwoStepAction } from './actions';
import { TwoStepForm } from './TwoStepForm';

export const metadata = { title: 'Two-step sign-in', robots: { index: false } };

export default async function TwoStepPage({ searchParams }: PageProps<'/two-step'>) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const s = await getSession();
  if (!s) redirect(withFlash(`/login?next=${encodeURIComponent(next)}`, { err: 'Your sign-in timed out. Sign in again.' }));
  if (!s.session.twoStepPending) redirect(next);
  return (
    <AuthShell
      title="Two-step sign-in"
      subtitle={<>Signing in as <strong className="text-slate-800">{s.user.email}</strong></>}
      footer={
        <form action={cancelTwoStepAction}>
          <SubmitButton variant="ghost" size="sm">Cancel and sign in as someone else</SubmitButton>
        </form>
      }
    >
      <div className="mb-5 flex items-start gap-3 rounded-lg bg-brand-soft/60 p-3 text-sm text-slate-700">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
        <p>Your account is protected with two-step sign-in. One more step and you&apos;re in.</p>
      </div>
      <TwoStepForm next={next} />
    </AuthShell>
  );
}
