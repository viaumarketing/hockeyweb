// An office page for something the league's plan doesn't include: what it is, and where to get it.
import { Sparkles } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';

export function NotInPlan({ title, what, detail, planName, slug, isAdmin = true }: {
  title: string;
  what: string;
  detail: string;
  planName: string | null | undefined;
  slug: string;
  isAdmin?: boolean;
}) {
  return (
    <>
      <PageHeader title={title} />
      <div className="card flex max-w-2xl flex-col items-start gap-3 p-6">
        <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent"><Sparkles className="size-5" aria-hidden /></span>
        <h2 className="text-lg font-bold text-slate-900">{what} {planName ? `isn't part of the ${planName} plan` : "isn't part of this league's plan"}</h2>
        <p className="text-sm text-slate-600">{detail}</p>
        {isAdmin
          ? <ButtonLink href={`/office/${slug}/billing`} variant="accent">See the plans</ButtonLink>
          : <p className="text-sm text-slate-500">A league admin can change the plan under Plan &amp; billing.</p>}
      </div>
    </>
  );
}
