import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { CSSProperties } from 'react';
import { ExternalLink } from 'lucide-react';
import { AccountMenu } from '@/components/layout/AccountMenu';
import { officeNav, roleFlags } from '@/components/layout/officeNav';
import { SideNav } from '@/components/layout/SideNav';
import { LeagueMark } from '@/components/league/LeagueMark';
import { officeLeaguesFor } from '@/lib/auth/office';
import { PlanBanner } from '@/components/office/PlanBanner';
import { isLeagueAdmin, isPlatformAdmin, roleLabel, rolesIn } from '@/lib/auth/permissions';
import { leaguePlanState } from '@/lib/billing/standing';
import { billingLock } from '@/lib/office/context';
import { requireLeagueStaff } from '@/lib/auth/viewer';
import { getCurrentSeason, getLeagueBySlug } from '@/lib/leagues';
import { officeAttention, officeBadges } from '@/lib/office/attention';
import { contrastText, safeColor } from '@/lib/text';

export async function generateMetadata({ params }: LayoutProps<'/office/[league]'>) {
  const league = await getLeagueBySlug((await params).league);
  return { title: { default: `Office · ${league?.name ?? 'League'}`, template: `%s · ${league?.shortName || league?.name || 'Office'} office` }, robots: { index: false } };
}

export default async function OfficeLayout({ children, params }: LayoutProps<'/office/[league]'>) {
  const league = await getLeagueBySlug((await params).league);
  if (!league) notFound();
  const viewer = await requireLeagueStaff(league.id);
  await billingLock(league, isPlatformAdmin(viewer));
  const [office, plan] = await Promise.all([officeLeaguesFor(viewer), leaguePlanState(league.id)]);
  const flags = roleFlags(rolesIn(viewer, league.id), isLeagueAdmin(viewer, league.id));
  const locked = plan.standing.officeLocked && !isPlatformAdmin(viewer);
  // the menu's counts: one cached read per league (none while the office is locked)
  const attention = locked ? null : await officeAttention(league, await getCurrentSeason(league.id)).catch(() => null);
  const teamIds = viewer.memberships.filter(m => m.leagueId === league.id && m.role === 'team' && m.teamId).map(m => m.teamId!);
  const badges = attention ? officeBadges(attention, { isAdmin: flags.admin, isScorekeeper: flags.scorekeeper, teamIds }) : {};
  const primary = safeColor(league.primaryColor, '#0b2346');
  const style = { '--brand': primary, '--brand-contrast': contrastText(primary) } as CSSProperties;
  const header = (
    <Link href={`/office/${league.slug}`} className="flex min-w-0 items-center gap-2.5">
      <LeagueMark league={league} size={32} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-bold text-slate-900">{league.shortName || league.name}</span>
        <span className="block truncate text-xs text-slate-500">{roleLabel(viewer, league.id)}</span>
      </span>
    </Link>
  );
  return (
    <div style={style} className="min-h-dvh bg-slate-50 lg:flex">
      <SideNav
        header={header}
        groups={officeNav(league.slug, flags, { locked, badges })}
        footer={
          <div className="space-y-2">
            <a href={`/${league.slug}`} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100">
              <ExternalLink className="size-4 text-slate-400" /> View the league site
            </a>
            {office.length > 1 && (
              <details className="text-sm">
                <summary className="cursor-pointer rounded-lg px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-100">Switch league</summary>
                <div className="mt-1 max-h-48 overflow-y-auto">
                  {office.filter(o => o.id !== league.id).map(o => (
                    <Link key={o.id} href={`/office/${o.slug}`} className="block truncate rounded px-4 py-1 text-slate-600 hover:bg-slate-100">{o.name}</Link>
                  ))}
                </div>
              </details>
            )}
          </div>
        }
      />
      <div className="min-w-0 flex-1">
        <div className="hidden h-16 items-center justify-end gap-3 border-b border-slate-200 bg-white px-6 lg:flex">
          <AccountMenu viewer={viewer} officeLeagues={office} tone="light" />
        </div>
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:py-8">
          <PlanBanner state={plan} slug={league.slug} tz={league.timezone} isAdmin={flags.admin} />
          {children}
        </div>
      </div>
    </div>
  );
}
