// Automatic suspensions waiting for the office (status pending), each with Confirm and Dismiss: on
// the discipline overview and at the top of the suspensions list. League admins only.
import Link from 'next/link';
import { Check, X } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { Suspension } from '@/lib/people/suspensions';
import { confirmSuspension, dismissSuspension } from './actions';

export function PendingSuspensions({ slug, base, list, abbr, from }: {
  slug: string;
  /** '/office/<slug>' */
  base: string;
  list: Suspension[];
  abbr: (teamId: number) => string;
  /** the page to come back to */
  from: 'overview' | 'list';
}) {
  if (!list.length) return null;
  return (
    <Card className="ring-1 ring-purple-200">
      <CardHeader
        title="Automatic suspensions to confirm"
        subtitle="A rule made these. They don’t count and the site doesn’t show them until you confirm them: the player may play meanwhile."
      />
      <ul className="divide-y divide-slate-100">
        {list.map(s => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">
                <Link href={`${base}/discipline/suspensions/${s.id}`} className="hover:underline">{s.who}</Link>
                <span className="font-normal text-slate-500"> · {abbr(s.servingTeamId)}</span>
              </p>
              <p className="text-sm text-slate-600">
                {s.infraction} · {s.lengthText}
                <span className="text-slate-500"> · {s.notes || 'Automatic'}</span>
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <form action={confirmSuspension.bind(null, slug, s.id, from)}>
                <SubmitButton size="sm" icon={<Check className="size-3.5" aria-hidden />} aria-label={`Confirm ${s.personName}’s suspension`}>Confirm</SubmitButton>
              </form>
              <form action={dismissSuspension.bind(null, slug, s.id, from)}>
                <SubmitButton variant="secondary" size="sm" icon={<X className="size-3.5" aria-hidden />} aria-label={`Dismiss ${s.personName}’s suspension`}
                  confirm={`Dismiss ${s.personName}’s automatic suspension? It won’t count.`}>Dismiss</SubmitButton>
              </form>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
