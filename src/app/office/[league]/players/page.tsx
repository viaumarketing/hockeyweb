import Link from 'next/link';
import { and, asc, count, eq, ilike, inArray, isNull, notInArray, or, type SQL } from 'drizzle-orm';
import { ChevronLeft, ChevronRight, Plus, Search, Shirt } from 'lucide-react';
import { db } from '@/db';
import { players, rosterEntries } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AutoSubmitSelect } from '@/components/office/client';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { buttonClass, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { ageOn } from '@/lib/dates';
import { ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { leagueTeams } from '@/lib/hockey/queries';
import { isOverage, seasonStartYear } from '@/lib/hockey/roster-rules';
import { getCurrentSeason } from '@/lib/leagues';
import { officeTeams, qs } from '@/lib/office/context';
import { words } from '@/lib/text';

export const metadata = { title: 'Players' };
const PER_PAGE = 50;

export default async function PlayersPage({ params, searchParams }: PageProps<'/office/[league]/players'>) {
  const [{ league: slug }, sp] = await Promise.all([params, searchParams]);
  const o = await officeTeams(slug);
  const [season, tm] = await Promise.all([getCurrentSeason(o.league.id), leagueTeams(o.league.id)]);
  const q = qs(sp.q).trim().slice(0, 60);
  const pos = qs(sp.pos);
  const teamParam = qs(sp.team);
  const page = Math.max(1, Math.min(1000, Number.parseInt(qs(sp.page), 10) || 1));

  const where: (SQL | undefined)[] = [eq(players.leagueId, o.league.id)];
  if (q) where.push(or(ilike(players.searchName, `%${words(q)}%`), ilike(players.lastName, `${q}%`), ilike(players.hometown, `%${q.replace(/[\\%_]/g, '\\$&')}%`)));
  if (pos === 'F') where.push(notInArray(players.position, ['D', 'G']));
  if (pos === 'D' || pos === 'G') where.push(eq(players.position, pos));
  const joinOn = season
    ? and(eq(rosterEntries.playerId, players.id), eq(rosterEntries.seasonId, season.id), notInArray(rosterEntries.status, ['released', 'traded']))
    : and(eq(rosterEntries.playerId, players.id), eq(rosterEntries.id, -1));
  if (!o.isAdmin) where.push(inArray(rosterEntries.teamId, o.teamIds.length ? o.teamIds : [0]));
  else if (teamParam === 'none') where.push(isNull(rosterEntries.id));
  else if (Number(teamParam) > 0) where.push(eq(rosterEntries.teamId, Number(teamParam)));

  const [rows, [total]] = await Promise.all([
    db.select({ p: players, teamId: rosterEntries.teamId, number: rosterEntries.number, status: rosterEntries.status })
      .from(players).leftJoin(rosterEntries, joinOn).where(and(...where))
      .orderBy(asc(players.lastName), asc(players.firstName), asc(players.id))
      .limit(PER_PAGE).offset((page - 1) * PER_PAGE),
    db.select({ n: count() }).from(players).leftJoin(rosterEntries, joinOn).where(and(...where)),
  ]);
  const pages = Math.max(1, Math.ceil(Number(total?.n ?? 0) / PER_PAGE));
  const link = (p: number) => {
    const u = new URLSearchParams();
    if (q) u.set('q', q);
    if (pos) u.set('pos', pos);
    if (teamParam) u.set('team', teamParam);
    if (p > 1) u.set('page', String(p));
    const s = u.toString();
    return `${o.base}/players${s ? `?${s}` : ''}`;
  };
  const teamsList = [...tm.values()].filter(t => o.isAdmin || o.teamIds.includes(t.id));
  // the league's roster limits count overage players (by birth year) and import players
  const overageAge = o.league.rules.roster.overageAge;
  const startYear = season ? seasonStartYear(season) : null;
  const overage = (birthdate: string | null) => !!overageAge && startYear !== null && isOverage(birthdate, startYear, overageAge);

  return (
    <>
      <PageHeader
        title="Players"
        subtitle={o.isAdmin ? `Every player in the league. Teams are this season’s${season ? ` (${season.name})` : ''}.` : 'The players on your rosters this season. Add players from your roster page.'}
        actions={o.isAdmin ? <ButtonLink href={`${o.base}/players/new`} icon={<Plus className="size-4" />}>Add a player</ButtonLink> : undefined}
      />
      <form method="get" className="mb-4 flex flex-wrap items-center gap-2" role="search">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search by name or hometown" aria-label="Search players by name or hometown" className="pl-9" />
        </div>
        <AutoSubmitSelect name="pos" defaultValue={pos} aria-label="Position" className="w-auto">
          <option value="">All positions</option>
          <option value="F">Forwards</option>
          <option value="D">Defence</option>
          <option value="G">Goalies</option>
        </AutoSubmitSelect>
        {o.isAdmin && (
          <AutoSubmitSelect name="team" defaultValue={teamParam} aria-label="Team" className="w-auto max-w-56">
            <option value="">All teams</option>
            {teamsList.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
            <option value="none">Not on a roster</option>
          </AutoSubmitSelect>
        )}
        <button type="submit" className={buttonClass('secondary', 'md')}>Search</button>
      </form>

      {rows.length ? (
        <Card>
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr><th>Player</th><th>Pos</th><th>Team</th><th className="num">#</th><th className="num">Age</th><th className="hidden md:table-cell">Hometown</th></tr>
              </thead>
              <tbody>
                {rows.map(({ p, teamId, number, status }) => {
                  const t = teamId ? tm.get(teamId) : null;
                  return (
                    <tr key={`${p.id}-${teamId ?? 0}`}>
                      <td>
                        <Link href={`${o.base}/players/${p.id}`} className="flex items-center gap-2.5">
                          <Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={30} />
                          <span className="font-semibold text-slate-900 hover:underline">{p.lastName}, {p.firstName}</span>
                          {p.isImport && <Badge tone="blue">Import</Badge>}
                          {overage(p.birthdate) && <Badge tone="amber">Overage</Badge>}
                        </Link>
                      </td>
                      <td>{p.position}</td>
                      <td>
                        {t ? (
                          <span className="flex items-center gap-2">
                            <TeamLogo team={t} size={20} />
                            <span>{t.abbr}</span>
                            {status && status !== 'active' && <Badge tone={status === 'ap' ? 'purple' : 'amber'}>{ROSTER_STATUS_LABEL[status]}</Badge>}
                          </span>
                        ) : <span className="text-slate-400">–</span>}
                      </td>
                      <td className="num">{number ?? ''}</td>
                      <td className="num">{ageOn(p.birthdate) ?? ''}</td>
                      <td className="hidden max-w-48 truncate text-slate-600 md:table-cell">{p.hometown ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-sm">
              {page > 1 ? <Link href={link(page - 1)} className={buttonClass('secondary', 'sm')}><ChevronLeft className="size-4" /> Previous</Link> : <span />}
              <span className="text-slate-500">Page {page} of {pages} · {Number(total?.n ?? 0)} players</span>
              {page < pages ? <Link href={link(page + 1)} className={buttonClass('secondary', 'sm')}>Next <ChevronRight className="size-4" /></Link> : <span />}
            </nav>
          )}
        </Card>
      ) : (
        <Empty icon={<Shirt />} title={q || pos || teamParam ? 'No player matches' : 'No players yet'}>
          {q || pos || teamParam ? 'Try another name or filter.' : o.isAdmin ? 'Add players here, or import each team’s roster from a spreadsheet on its roster page.' : 'Add players from your roster page.'}
        </Empty>
      )}
    </>
  );
}
