import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Card, CardBody } from '@/components/ui/Card';
import { safeNext } from '@/lib/auth/next-path';
import { getViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { LoginForm } from './LoginForm';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  if (await getViewer()) redirect(next);
  return (
    <main className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <h1 className="text-center font-display text-4xl font-extrabold uppercase">Sign in</h1>
      <p className="mt-2 text-center text-slate-600">One account for every league on {await platformName()}.</p>
      <Card className="mt-8">
        <CardBody className="p-6 sm:p-8">
          <LoginForm next={next} />
          <p className="mt-4 border-t border-slate-100 pt-4 text-center text-sm text-slate-600">
            No password handy? <Link href={`/magic${sp.next ? `?next=${encodeURIComponent(String(sp.next))}` : ''}`} className="link">Email me a sign-in link</Link>
          </p>
        </CardBody>
      </Card>
      <p className="mt-6 text-center text-sm text-slate-600">
        New here? <Link href={`/signup${sp.next ? `?next=${encodeURIComponent(String(sp.next))}` : ''}`} className="link">Create an account</Link>
      </p>
    </main>
  );
}
