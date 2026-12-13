import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/account/AuthShell';
import { safeNext } from '@/lib/auth/next-path';
import { getViewer } from '@/lib/auth/viewer';
import { normalizeEmail } from '@/lib/text';
import { MagicForm } from './MagicForm';

export const metadata = { title: 'Sign in with an email link', robots: { index: false } };

export default async function MagicPage({ searchParams }: PageProps<'/magic'>) {
  const sp = await searchParams;
  const next = safeNext(sp.next, '/my');
  if (await getViewer()) redirect(next);
  const email = normalizeEmail(typeof sp.email === 'string' ? sp.email : '');
  return (
    <AuthShell
      title="Sign in by email"
      subtitle="No password needed: we'll email you a link that signs you in."
      footer={<>Have your password? <Link href={`/login${sp.next ? `?next=${encodeURIComponent(next)}` : ''}`} className="link">Sign in with it</Link></>}
    >
      <MagicForm next={next} email={email} />
    </AuthShell>
  );
}
