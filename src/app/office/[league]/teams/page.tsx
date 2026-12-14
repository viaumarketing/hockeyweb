import Link from 'next/link';
import { and, count, eq, inArray, notInArray } from 'drizzle-orm';
import { ArrowDown, ArrowUp, Plus, Shield } from 'lucide-react';
import { db } from '@/db';
import { rosterEntries, venues } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { leaguePlanState, teamsInUse } from '@/lib/billing/standing';
import { leagueTeams, seasonTeamList } from '@/lib/hockey/queries';
import { getCurrentSeason } from '@/lib/leagues';
import { problemsByTeam } from '@/lib/office/roster-limits';
import { officeTeams } from '@/lib/office/context';
import { moveTeam } from './actions';

export const metadata = { title: 'Teams' };

export default async function TeamsPage({ params }: PageProps<'/office/[league]/teams'>) {
  const slug = (await params).league;
  const o = await officeTeams(slug);
  const [tm, season, venueRows, plan, active] = await Promise.all([
    leagueTeams(o.league.id),
    getCurrentSeason(o.league.id),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)),
    leaguePlanState(o.league.id),
    teamsInUse(o.league.id),
  ]);
  const limit = o.isAdmin && plan.maxTeams != null
    ? `${active} of ${plan.maxTeams} active team${plan.maxTeams === 1 ? '' : 's'} the ${plan.plan?.name ?? 'league'} plan allows.`
    : null;
  const list = [...tm.values()].filter(t => o.isAdmin || o.teamIds.includes(t.id));
  const [inSeason, rosterCounts, overLimits] = await Promise.all([
    season ? seasonTeamList(o.league.id, season.id) : Promise.resolve([]),
    season && list.length
      ? db.select({ teamId: rosterEntries.teamId, n: count() }).from(rosterEntries)
        .where(and(eq(rosterEntries.seasonId, season.id), inArray(rosterEntries.teamId, list.map(t => t.id)), notInArray(rosterEntries.status, ['released', 'traded'])))
        .groupBy(rosterEntries.teamId)
      : Promise.resolve([]),
    // teams over one of the league's roster limits
    season && list.length ? problemsByTeam(o.league, season, list.map(t => t.id)).catch(() => new Map()) : Promise.resolve(new Map()),
  ]);
  const division = new Map(inSeason.map(t => [t.id, t.divisionName]));
  const players = new Map(rosterCounts.map(r => [r.teamId, Number(r.n)]));
  const venueName = new Map(venueRows.map(v => [v.id, v.name]));

  return (
    <>
      <PageHeader
        title="Teams"
        subtitle={o.isAdmin ? `Every team of the league, in the order the league lists them.${limit ? ` ${limit}` : ''}` : 'The teams you manage.'}
        actions={o.isAdmin ? <ButtonLink href={`${o.base}/teams/new`} icon={<Plus className="size-4" />}>Add a team</ButtonLink> : undefined}
      />
      {list.length ? (
        <Card>
          <ul className="divide-y divide-slate-100">
            {list.map((t, i) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:flex-nowrap sm:px-5">
                <Link href={`${o.base}/teams/${t.id}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <TeamLogo team={t} size={40} />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-900">{t.city} {t.name}</span>
                    <span className="block truncate text-sm text-slate-500">
                      {[t.abbr, division.get(t.id), t.homeVenueId ? venueName.get(t.homeVenueId) : null].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </Link>
                <div className="flex items-center gap-2">
                  {!t.active && <Badge>Inactive</Badge>}
                  {season && division.has(t.id) && <Badge tone="blue">{players.get(t.id) ?? 0} players</Badge>}
                  {overLimits.has(t.id) && <Badge tone="amber">Over a roster limit</Badge>}
                  {season && !division.has(t.id) && t.active && <Badge tone="amber">Not in {season.name}</Badge>}
                </div>
                <div className="flex items-center gap-1.5">
                  <ButtonLink href={`${o.base}/teams/${t.id}/roster`} size="sm" variant="secondary">Roster</ButtonLink>
                  <ButtonLink href={`${o.base}/teams/${t.id}`} size="sm" variant="ghost">Edit</ButtonLink>
                  {o.isAdmin && list.length > 1 && (
                    <span className="ml-1 hidden items-center sm:flex">
                      <form action={moveTeam.bind(null, slug, t.id, 'up')}>
                        <SubmitButton size="xs" variant="ghost" disabled={i === 0} aria-label={`Move ${t.name} up`} icon={<ArrowUp className="size-3.5" />} />
                      </form>
                      <form action={moveTeam.bind(null, slug, t.id, 'down')}>
                        <SubmitButton size="xs" variant="ghost" disabled={i === list.length - 1} aria-label={`Move ${t.name} down`} icon={<ArrowDown className="size-3.5" />} />
                      </form>
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <Empty
          icon={<Shield />}
          title={o.isAdmin ? 'No teams yet' : 'No team to manage'}
          action={o.isAdmin ? <ButtonLink href={`${o.base}/teams/new`} icon={<Plus className="size-4" />}>Add the first team</ButtonLink> : undefined}
        >
          {o.isAdmin ? 'Add the league’s teams: their colours and logos dress the league’s site and scoreboards.' : 'Ask the league office to link your account to your team.'}
        </Empty>
      )}
    </>
  );
}
