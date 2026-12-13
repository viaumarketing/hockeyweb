// Deleting an account: what goes, what stays (receipts), and what has to happen first.
import { ArrowLeft, Check, X } from 'lucide-react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { deletionBlocker, userById } from '@/lib/accounts/users';
import { requireViewer } from '@/lib/auth/viewer';
import { DeleteForm } from './DeleteForm';

export const metadata = { title: 'Delete your account', robots: { index: false } };

export default async function DeleteAccountPage() {
  const viewer = await requireViewer('/account/delete');
  const user = await userById(viewer.id);
  if (!user) redirect('/');
  const blocked = await deletionBlocker(user);
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link href="/account" className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900">
        <ArrowLeft className="size-4" aria-hidden /> Profile
      </Link>
      <Card>
        <CardHeader title="Delete your account" subtitle={user.email} />
        <CardBody className="space-y-5 text-sm">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <h3 className="font-semibold text-slate-900">Deleted</h3>
              <ul className="mt-2 space-y-1.5 text-slate-600">
                {['Your sign-in, password and two-step setup', 'The teams and leagues you follow', 'Your alert settings and photo', 'Every device signs out'].map(t => (
                  <li key={t} className="flex gap-2"><X className="mt-0.5 size-4 shrink-0 text-red-500" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="font-semibold text-slate-900">Kept</h3>
              <ul className="mt-2 space-y-1.5 text-slate-600">
                {['Receipts and payments, under your email address, for the platform’s records', 'Stats and game sheets, which belong to the leagues'].map(t => (
                  <li key={t} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />{t}</li>
                ))}
              </ul>
            </div>
          </div>
          {blocked ? (
            <Notice tone="warning" title="Not yet">
              {blocked}
              {/subscription/.test(blocked) && <> <Link href="/account/purchases" className="font-semibold underline">Packages &amp; passes</Link></>}
            </Notice>
          ) : (
            <div className="border-t border-slate-100 pt-5">
              <DeleteForm hasPassword={!!user.passwordHash} email={user.email} />
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
