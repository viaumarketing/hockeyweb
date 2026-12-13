// What an emailed link that no longer works shows, with the way to get a new one.
import { Clock3 } from 'lucide-react';
import { AuthNotice } from './AuthShell';
import { ButtonLink } from '@/components/ui/Button';

const COPY = {
  reset: { lines: ['Password links work once, for one hour, and only the newest one works.'], label: 'Send me a new link', href: '/forgot' },
  magic: { lines: ['Sign-in links work once, for 20 minutes, and only the newest one works.'], label: 'Send me a new link', href: '/magic' },
} as const;

export function ExpiredLink({ kind }: { kind: keyof typeof COPY }) {
  const c = COPY[kind];
  return (
    <AuthNotice icon={<Clock3 />} title="This link has expired" action={<ButtonLink href={c.href} size="lg" className="w-full">{c.label}</ButtonLink>}>
      {c.lines.map(l => <p key={l}>{l}</p>)}
    </AuthNotice>
  );
}
