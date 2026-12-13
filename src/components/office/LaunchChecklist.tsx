// The office dashboard's launch checklist, while a new league's site is still hidden:
// what to set up first, and the button that makes the site public.
import Link from 'next/link';
import { and, count, eq } from 'drizzle-orm';
import { CheckCircle2, Circle, Rocket } from 'lucide-react';
import { goLiveAction } from '@/app/office/[league]/launch-actions';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { games } from '@/db/schema';
import { teamsInUse } from '@/lib/billing/standing';
import { cx } from '@/lib/cx';

export async function LaunchChecklist({ league, base, seasonId }: {
  league: { id: number; slug: string; name: string; logoKey: string | null };
  base: string;
  seasonId: number | null;
}) {
  const [teamCount, [scheduled]] = await Promise.all([
    teamsInUse(league.id),
    seasonId
      ? db.select({ n: count() }).from(games).where(and(eq(games.leagueId, league.id), eq(games.seasonId, seasonId)))
      : Promise.resolve([{ n: 0 }]),
  ]);
  const steps = [
    { done: seasonId != null, label: 'Create the season', href: `${base}/seasons` },
    { done: teamCount > 0, label: teamCount ? `Add the teams (${teamCount} so far)` : 'Add the teams', href: `${base}/teams` },
    { done: Number(scheduled?.n ?? 0) > 0, label: 'Build the schedule', href: `${base}/schedule` },
    { done: !!league.logoKey, label: 'Add the logo and colours', href: `${base}/settings/branding` },
    { done: false, label: 'Invite the staff: scorekeepers, team managers, editors', href: `${base}/staff`, optional: true },
  ];
  const left = steps.filter(s => !s.done && !s.optional).length;
  return (
    <Card>
      <CardHeader
        title="Launch checklist"
        subtitle={`The site is hidden: only staff can see it. ${left ? `${left} step${left === 1 ? '' : 's'} to go, then make it public.` : 'Everything is ready: make it public when you are.'}`}
      />
      <CardBody className="space-y-4">
        <ol className="space-y-2">
          {steps.map(s => (
            <li key={s.label}>
              <Link href={s.href} className="group flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                {s.done
                  ? <CheckCircle2 className="size-5 shrink-0 text-emerald-500" aria-label="Done" />
                  : <Circle className="size-5 shrink-0 text-slate-300" aria-label="To do" />}
                <span className={cx('text-sm', s.done ? 'text-slate-500 line-through' : 'font-medium text-slate-900')}>{s.label}</span>
                {s.optional && !s.done && <span className="text-xs text-slate-400">optional</span>}
              </Link>
            </li>
          ))}
        </ol>
        <form action={goLiveAction.bind(null, league.slug)} className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
          <SubmitButton variant="accent" icon={<Rocket className="size-4" />} pendingText="Publishing…"
            confirm={left ? `There ${left === 1 ? 'is still 1 step' : `are still ${left} steps`} left. Make ${league.name}'s site public anyway?` : `Make ${league.name}'s site public?`}>
            Make the site public
          </SubmitButton>
          <p className="text-sm text-slate-500">Fans find it on the platform once it&apos;s public. You can hide it again in Settings.</p>
        </form>
      </CardBody>
    </Card>
  );
}
