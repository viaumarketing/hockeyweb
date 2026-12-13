import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/account/AuthShell';
import { safeNext } from '@/lib/auth/next-path';
import { getViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { SignupForm } from './SignupForm';

export const metadata = { title: 'Create your account', robots: { index: false } };

export default async function SignupPage({ searchParams }: PageProps<'/signup'>) {
  const sp = await searchParams;
  const next = safeNext(sp.next, '/my');
  if (await getViewer()) redirect(next);
  const q = sp.next ? `?next=${encodeURIComponent(String(sp.next))}` : '';
  return (
    <AuthShell
      title="Create your account"
      subtitle={`One account for every league on ${await platformName()}.`}
      footer={<>Already have an account? <Link href={`/login${q}`} className="link">Sign in</Link></>}
    >
      <SignupForm next={next} />
    </AuthShell>
  );
}
