import { AuthShell } from '@/components/account/AuthShell';
import { ExpiredLink } from '@/components/account/ExpiredLink';
import { userById } from '@/lib/accounts/users';
import { peekUserToken } from '@/lib/auth/user-tokens';
import { ResetForm } from './ResetForm';

export const metadata = { title: 'Choose a new password', robots: { index: false } };

export default async function ResetPage({ searchParams }: PageProps<'/reset'>) {
  const sp = await searchParams;
  const token = typeof sp.token === 'string' ? sp.token : '';
  const t = await peekUserToken('reset', token);
  const user = t?.userId ? await userById(t.userId) : null;
  // a link to an address the account no longer has stops working
  const ok = t && user && !user.disabledAt && user.email === t.email;
  return (
    <AuthShell title="Choose a new password">
      {ok ? <ResetForm token={token} email={user.email} name={user.name} /> : <ExpiredLink kind="reset" />}
    </AuthShell>
  );
}
