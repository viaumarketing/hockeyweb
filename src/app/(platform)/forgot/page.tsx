import Link from 'next/link';
import { AuthShell } from '@/components/account/AuthShell';
import { getViewer } from '@/lib/auth/viewer';
import { normalizeEmail } from '@/lib/text';
import { ForgotForm } from './ForgotForm';

export const metadata = { title: 'Forgot your password?', robots: { index: false } };

export default async function ForgotPage({ searchParams }: PageProps<'/forgot'>) {
  const sp = await searchParams;
  const viewer = await getViewer();
  const email = normalizeEmail(typeof sp.email === 'string' ? sp.email : viewer?.email ?? '');
  return (
    <AuthShell
      title="Forgot your password?"
      subtitle="We'll email you a link to choose a new one."
      footer={<>Rather not type a password? <Link href="/magic" className="link">Email me a sign-in link</Link></>}
    >
      <ForgotForm email={email} />
    </AuthShell>
  );
}
