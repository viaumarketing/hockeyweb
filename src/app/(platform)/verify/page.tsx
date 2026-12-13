// The link in "confirm your email" messages: confirms a new account's address, or moves an
// account to the new address it asked for.
import { CheckCircle2, MailWarning } from 'lucide-react';
import { redirect } from 'next/navigation';
import { AuthNotice, AuthShell } from '@/components/account/AuthShell';
import { ButtonLink } from '@/components/ui/Button';
import { confirmEmailToken } from '@/lib/accounts/users';
import { getViewer } from '@/lib/auth/viewer';
import { withFlash } from '@/lib/forms';

export const metadata = { title: 'Confirm your email', robots: { index: false } };

export default async function VerifyPage({ searchParams }: PageProps<'/verify'>) {
  const sp = await searchParams;
  const token = typeof sp.token === 'string' ? sp.token : '';
  const viewer = await getViewer();
  const r = await confirmEmailToken(token);

  if (r.ok) {
    const msg = r.kind === 'changed' ? `Your account now uses ${r.user.email}.` : `Thanks! ${r.user.email} is confirmed.`;
    if (viewer?.id === r.user.id) redirect(withFlash('/account', { ok: msg }));
    return (
      <AuthShell title="Email confirmed">
        <AuthNotice icon={<CheckCircle2 />} title={r.kind === 'changed' ? 'Address changed' : 'All set'} action={<ButtonLink href="/login?next=/my" size="lg" className="w-full">Sign in</ButtonLink>}>
          <p>{msg}</p>
        </AuthNotice>
      </AuthShell>
    );
  }

  if (viewer?.emailVerified && r.reason === 'invalid') {
    redirect(withFlash('/account', { ok: 'Your email address is already confirmed.' }));
  }
  return (
    <AuthShell title="Confirm your email">
      <AuthNotice
        icon={<MailWarning />}
        title={r.reason === 'taken' ? 'Address in use' : 'This link has expired'}
        action={viewer
          ? <ButtonLink href="/account" size="lg" className="w-full">Go to my account</ButtonLink>
          : <ButtonLink href="/login?next=/account" size="lg" className="w-full">Sign in</ButtonLink>}
      >
        {r.reason === 'taken'
          ? <p>Another account started using that address, so yours keeps its current one.</p>
          : <>
              <p>Email links work for 3 days, only the newest one works, and each works once.</p>
              <p>Sign in and ask for a new link from your account page.</p>
            </>}
      </AuthNotice>
    </AuthShell>
  );
}
