// "My registrations" on My Hockey (/my): what the person signed up for in every league, with where
// each stands and a link to it. Nothing shows for someone who never registered.
import Link from 'next/link';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { shortDate } from '@/lib/commerce/pricing';
import { signupPath } from '@/lib/registration/paths';
import { signupState } from '@/lib/registration/rules';
import { mySignups } from '@/lib/registration/signups';

export async function MyRegistrations({ userId }: { userId: number }) {
  const list = await mySignups(userId, 12);
  if (!list.length) return null;
  return (
    <section aria-labelledby="registrations">
      <div className="mb-3 flex items-end justify-between gap-3">
        <h2 id="registrations" className="flex items-center gap-2 font-display text-xl font-bold uppercase tracking-wide text-slate-900 [&_svg]:size-5">
          <ClipboardCheck aria-hidden />My registrations
        </h2>
      </div>
      <Card>
        <ul className="divide-y divide-slate-100">
          {list.map(r => {
            const st = signupState(r);
            return (
              <li key={r.id}>
                <Link href={signupPath(r.league.slug, r.form.slug, r.id)} className="group flex items-center gap-3 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-slate-900 group-hover:text-brand">{r.form.title}</span>
                    <span className="block truncate text-xs text-slate-500">{r.firstName} {r.lastName} · {r.league.name} · {shortDate(r.createdAt, r.league.timezone)}</span>
                  </span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  <ChevronRight className="size-4 shrink-0 text-slate-400 group-hover:text-brand" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </section>
  );
}
