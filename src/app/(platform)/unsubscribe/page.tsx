// The "Stop these emails" link in alert emails. Opening it only asks (mail programs open links to
// check them); the button turns the emails off. No sign-in needed: the link is signed.
import { LinkIcon } from 'lucide-react';
import { AuthNotice, AuthShell } from '@/components/account/AuthShell';
import { ButtonLink } from '@/components/ui/Button';
import { readUnsubscribeToken, unsubscribeToken } from '@/lib/accounts/alerts';
import { maskEmail } from '@/lib/accounts/emails';
import { UnsubscribeForm } from './UnsubscribeForm';

export const metadata = { title: 'Stop alert emails', robots: { index: false } };

export default async function UnsubscribePage({ searchParams }: PageProps<'/unsubscribe'>) {
  const sp = await searchParams;
  const token = typeof sp.token === 'string' ? sp.token : '';
  const link = await readUnsubscribeToken(token);
  if (!link) {
    return (
      <AuthShell title="Alert emails">
        <AuthNotice icon={<LinkIcon />} title="This link doesn't work"
          action={<ButtonLink href="/account/following#alerts" className="w-full">Choose my emails</ButtonLink>}>
          <p>It may have been cut short when it was copied. You can choose which emails you get in your account.</p>
        </AuthNotice>
      </AuthShell>
    );
  }
  const allToken = link.kind === 'all' ? null : await unsubscribeToken(link.userId, 'all');
  return (
    <AuthShell title="Alert emails">
      <UnsubscribeForm token={token} allToken={allToken} name={link.name} email={maskEmail(link.email)} />
    </AuthShell>
  );
}
