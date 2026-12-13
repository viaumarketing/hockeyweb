import Link from 'next/link';
import { Building2, ChevronRight, Plus } from 'lucide-react';
import { LEAGUE_STATUS } from '@/components/admin/bits';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { billingByLeague } from '@/lib/billing/console';
import { STANDING_LABELS, STANDING_TONE, standingOf } from '@/lib/billing/rules';
import { consoleLeagues } from '@/lib/commerce/console';
import { hoursLabel } from '@/lib/commerce/reports';
import { getStoreSettings } from '@/lib/commerce/settings';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Leagues' };

export default async function LeaguesAdmin({ searchParams }: PageProps<'/admin/leagues'>) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const status = typeof sp.status === 'string' && sp.status in LEAGUE_STATUS ? sp.status : '';
  const [all, store, plans] = await Promise.all([consoleLeagues(), getStoreSettings(), billingByLeague()]);
  const now = Date.now();
  const rows = status ? all.filter(l => l.status === status) : all;
  const count = (s: string) => all.filter(l => l.status === s).length;
  return (
    <>
      <PageHeader
        title="Leagues"
        subtitle="Every league on the platform: who runs it, whether the public sees it, and how it's doing."
        actions={<ButtonLink href="/admin/leagues/new" icon={<Plus className="size-4" />}>New league</ButtonLink>}
      />
      {all.length > 0 && (
        <PillLinks className="mb-4" items={[
          { href: '/admin/leagues', label: `All · ${all.length}`, active: !status },
          { href: '/admin/leagues?status=active', label: `Public · ${count('active')}`, active: status === 'active' },
          { href: '/admin/leagues?status=hidden', label: `Setting up · ${count('hidden')}`, active: status === 'hidden' },
          { href: '/admin/leagues?status=archived', label: `Archived · ${count('archived')}`, active: status === 'archived' },
        ]} />
      )}
      {!all.length ? (
        <Empty icon={<Building2 />} title="No leagues yet" action={<ButtonLink href="/admin/leagues/new">Add the first league</ButtonLink>}>
          A league gets its own site, office, schedule and store.
        </Empty>
      ) : (
        <Card>
          {rows.length ? (
            <ul className="divide-y divide-slate-100">
              {rows.map(l => {
                const st = LEAGUE_STATUS[l.status] ?? LEAGUE_STATUS.active;
                return (
                  <li key={l.id}>
                    <Link href={`/admin/leagues/${l.id}`} className="group flex items-center gap-4 px-5 py-4 hover:bg-slate-50">
                      <LeagueMark league={l} size={40} />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 group-hover:underline">{l.name}</span>
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {l.status === 'active' && !l.listed && <Badge>Not in the directory</Badge>}
                          {(() => {
                            const p = plans.get(l.id);
                            if (!p) return null;
                            const kind = standingOf(p.billing, now, store.planGraceDays).kind;
                            const tone = ({ good: 'green', warn: 'amber', bad: 'red', info: 'blue', neutral: 'neutral' } as const)[STANDING_TONE[kind]];
                            return <Badge tone={tone}>{p.planName ?? 'Plan'}{kind === 'active' ? '' : ` · ${STANDING_LABELS[kind].toLowerCase()}`}</Badge>;
                          })()}
                        </p>
                        <p className="mt-0.5 truncate text-sm text-slate-500">
                          /{l.slug}{l.level ? ` · ${l.level}` : ''}{l.region ? ` · ${l.region}` : ''} · {l.teams} {l.teams === 1 ? 'team' : 'teams'} · {l.admins} {l.admins === 1 ? 'admin' : 'admins'}
                        </p>
                      </div>
                      <div className="hidden w-28 shrink-0 text-right sm:block">
                        <p className="text-sm font-semibold tabular-nums text-slate-900">{formatMoney(l.sales30, store.currency)}</p>
                        <p className="text-xs text-slate-500">own sales, 30 days</p>
                      </div>
                      <div className="hidden w-28 shrink-0 text-right md:block">
                        <p className="text-sm font-semibold tabular-nums text-slate-900">{hoursLabel(l.watched30)}</p>
                        <p className="text-xs text-slate-500">watched, 30 days</p>
                      </div>
                      <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : <p className="px-5 py-10 text-center text-sm text-slate-500">No leagues here.</p>}
        </Card>
      )}
    </>
  );
}
