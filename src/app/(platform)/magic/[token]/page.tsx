// The link in a sign-in email. Opening it shows a button; the button signs in. Mail scanners that
// open every link in a message don't use it up.
import { LogIn } from 'lucide-react';
import { AuthNotice, AuthShell } from '@/components/account/AuthShell';
import { ExpiredLink } from '@/components/account/ExpiredLink';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { maskEmail } from '@/lib/accounts/emails';
import { userById } from '@/lib/accounts/users';
import { peekUserToken } from '@/lib/auth/user-tokens';
import { signInWithLinkAction } from '../actions';

export const metadata = { title: 'Sign in', robots: { index: false } };

export default async function MagicLinkPage({ params }: PageProps<'/magic/[token]'>) {
  const { token } = await params;
  const t = await peekUserToken('magic', token);
  const user = t?.userId ? await userById(t.userId) : null;
  if (!t || !user || user.disabledAt || user.email !== t.email) {
    return (
      <AuthShell title="Sign in">
        <ExpiredLink kind="magic" />
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Sign in">
      <AuthNotice icon={<LogIn />} title="Welcome back">
        <p>Continue as <strong className="text-slate-800">{maskEmail(user.email)}</strong>.</p>
      </AuthNotice>
      <form action={signInWithLinkAction.bind(null, token)} className="mt-6">
        <SubmitButton className="w-full" size="lg" variant="accent" pendingText="Signing in…">Sign me in</SubmitButton>
      </form>
    </AuthShell>
  );
}
