// The account pages: a header with who is signed in, and the tabs.
import { Star } from 'lucide-react';
import { AccountNav } from '@/components/account/AccountNav';
import { Avatar } from '@/components/ui/Avatar';
import { ButtonLink } from '@/components/ui/Button';
import { userById } from '@/lib/accounts/users';
import { displayName } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';

export default async function AccountLayout({ children }: LayoutProps<'/account'>) {
  const viewer = await requireViewer();
  const user = await userById(viewer.id);
  const name = displayName(viewer);
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <div className="mb-6 flex items-center gap-4">
        <Avatar name={name} photoKey={user?.avatarKey} size={60} className="ring-4 ring-white" />
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Your account</p>
          <h1 className="line-clamp-2 break-words font-display text-2xl font-extrabold uppercase leading-tight tracking-tight text-slate-900 sm:text-4xl">{name}</h1>
          <p className="truncate text-sm text-slate-500">{viewer.email}</p>
        </div>
        {/* phones reach My Hockey from the links further down the page */}
        <div className="hidden shrink-0 sm:block">
          <ButtonLink href="/my" variant="secondary" icon={<Star className="size-4" aria-hidden />}>My Hockey</ButtonLink>
        </div>
      </div>
      <AccountNav />
      <div className="mt-6">{children}</div>
    </main>
  );
}
