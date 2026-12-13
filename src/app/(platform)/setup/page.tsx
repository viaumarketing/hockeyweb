// First run: the link boot.ts prints when the platform has no owner yet.
import { KeyRound, ShieldAlert } from 'lucide-react';
import { AuthNotice, AuthShell } from '@/components/account/AuthShell';
import { ButtonLink } from '@/components/ui/Button';
import { within } from '@/lib/accounts/limits';
import { hasOwner, setupCodeValid } from '@/lib/accounts/setup';
import { clientIp } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { SetupForm } from './SetupForm';

export const metadata = { title: 'Set up the platform', robots: { index: false } };

export default async function SetupPage({ searchParams }: PageProps<'/setup'>) {
  const sp = await searchParams;
  const code = typeof sp.code === 'string' ? sp.code : '';
  if (await hasOwner()) {
    return (
      <AuthShell title="Set up">
        <AuthNotice icon={<KeyRound />} title="Already set up" action={<ButtonLink href="/login" size="lg" className="w-full">Sign in</ButtonLink>}>
          <p>{await platformName()} has an owner, so this link no longer works. Owners add other admins from the platform console.</p>
        </AuthNotice>
      </AuthShell>
    );
  }
  const ok = (await within('setupIp', (await clientIp()) || 'unknown')) && (await setupCodeValid(code));
  if (!ok) {
    return (
      <AuthShell title="Set up">
        <AuthNotice icon={<ShieldAlert />} title="This link doesn't work">
          <p>Setup links are printed in the server&apos;s log when it starts without an owner, and only the newest one works.</p>
          <p>Copy the whole link from the log, or set <code className="rounded bg-slate-100 px-1">ADMIN_EMAIL</code> and <code className="rounded bg-slate-100 px-1">ADMIN_PASSWORD</code> and restart.</p>
        </AuthNotice>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={`Welcome to ${await platformName()}`} subtitle="Create the owner account. The owner runs the platform: leagues, packages, payments and admins.">
      <SetupForm code={code} />
    </AuthShell>
  );
}
