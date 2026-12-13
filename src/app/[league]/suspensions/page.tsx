// The league's published suspensions: who is suspended now (the reason, the game it came from, how
// many games are served and the next game missed), and the suspensions of a season already served.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { AutoSelect } from '@/components/site/AutoSelect';
import { StateBadge, SuspTag } from '@/components/site/Discipline';
import { FilterForm } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { formatDay } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { publicSuspensions, versus, type GameBrief, type ShownSuspension } from '@/lib/site/discipline';
import { one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params }: PageProps<'/[league]/suspensions'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: 'Suspensions', description: `Who is suspended in the ${site.league.name}, for how long, and the next game they miss.` };
}

export default async function SuspensionsPage({ params, searchParams }: PageProps<'/[league]/suspensions'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const [seasons, season, teams, team] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season), leagueTeams(league.id), findTeam(league.id, one(sp.team))]);
  const all = await publicSuspensions(league.id, { teamId: team?.id });
  const current = all.filter(s => s.current);
  const past = all.filter(s => !s.current && season && s.seasonId === season.id).slice(0, 100);
  const abbr = (id: number) => { const t = teams.get(id); return t ? t.abbr || t.name : '?'; };
  const vs = (g: GameBrief, teamId: number) => versus(g, teamId, abbr);
  const gameHref = (id: number) => href(site, `/games/${id}`);

  const who = (s: ShownSuspension, tag: boolean) => (
    <>
      {s.playerId ? <Link href={href(site, `/players/${s.playerId}`)} className="font-medium text-slate-900 hover:text-brand hover:underline">{s.personName}</Link>
        : <span className="font-medium text-slate-900">{s.personName}</span>}
      {tag && <SuspTag className="ml-1.5" />}
    </>
  );
  const teamCell = (id: number) => {
    const t = teams.get(id);
    if (!t) return '—';
    return (
      <Link href={href(site, `/teams/${t.slug}`)} className="flex items-center gap-2 font-medium text-slate-800 hover:underline">
        <TeamLogo team={t} size={20} />{t.abbr || t.name}
      </Link>
    );
  };
  const gameCell = (g: GameBrief | null, teamId: number, withDate = true) => (g
    ? <Link href={gameHref(g.id)} className="hover:text-brand hover:underline">{withDate ? `${formatDay(g.date, 'day')} ` : ''}{vs(g, teamId)}</Link>
    : <span className="text-slate-400">—</span>);
  const role = (s: ShownSuspension) => (s.personType === 'player' ? 'Player' : s.personRole || 'Team staff');

  return (
    <Page>
      <PageHeader
        eyebrow={`${league.shortName || league.name} · Discipline`}
        title="Suspensions"
        subtitle={team ? `${team.city} ${team.name}`.trim() : undefined}
        actions={(
          <FilterForm action={href(site, '/suspensions')}>
            <SeasonSelect seasons={seasons} value={season?.id} />
            <AutoSelect key={`t${team?.id ?? ''}`} label="Team" name="team" defaultValue={team?.slug ?? ''}>
              <option value="">All teams</option>
              {[...teams.values()].filter(t => t.active || t.id === team?.id).sort((a, b) => a.city.localeCompare(b.city)).map(t => <option key={t.id} value={t.slug}>{t.city} {t.name}</option>)}
            </AutoSelect>
          </FilterForm>
        )}
      />
      <div className="grid gap-6">
        <Card>
          <CardHeader title="Currently suspended" action={<span className="text-sm text-slate-500">{current.length} {current.length === 1 ? 'person' : 'people'}</span>} />
          {current.length === 0 ? (
            <div className="flex items-center gap-3 px-5 py-8 text-sm text-slate-600">
              <ShieldCheck className="size-5 text-emerald-600" aria-hidden />
              Nobody{team ? ` on the ${team.city} ${team.name}`.trimEnd() : ''} is suspended right now.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Current suspensions</caption>
                <thead>
                  <tr>
                    <th scope="col" className="!pl-5">Suspended</th>
                    <th scope="col">Team</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Incident</th>
                    <th scope="col">Length</th>
                    <th scope="col" className="num">Served</th>
                    <th scope="col" className="!pr-5">Next game missed</th>
                  </tr>
                </thead>
                <tbody>
                  {current.map(s => (
                    <tr key={s.id}>
                      <td className="!pl-5">
                        <p>{who(s, true)}</p>
                        <p className="text-xs text-slate-500">{role(s)}{s.state === 'upcoming' ? ` · starts ${formatDay(s.startDate, 'day')}` : ''}</p>
                      </td>
                      <td>{teamCell(s.servingTeamId)}</td>
                      <td className="!whitespace-normal">{s.infraction}</td>
                      <td>{gameCell(s.incident, s.teamId)}</td>
                      <td>{s.lengthText}</td>
                      <td className="num">{s.kind === 'games' ? `${s.served} of ${s.games ?? 0}` : `${s.covered.filter(g => g.served).length} GP`}</td>
                      <td className="!pr-5">
                        {gameCell(s.nextGame, s.servingTeamId)}
                        {s.carriesOver && <p className="text-xs text-slate-500">Carries over to the next games played</p>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title={season?.isCurrent || !season ? 'Served this season' : `Served in ${season.name}`} />
          {past.length === 0 ? (
            <p className="px-5 py-8 text-sm text-slate-600">No suspensions served{season?.isCurrent || !season ? ' yet this season' : ` in ${season.name}`}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Suspensions served</caption>
                <thead>
                  <tr>
                    <th scope="col" className="!pl-5">Date</th>
                    <th scope="col">Suspended</th>
                    <th scope="col">Team</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Incident</th>
                    <th scope="col">Length</th>
                    <th scope="col" className="!pr-5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {past.map(s => (
                    <tr key={s.id}>
                      <td className="!pl-5 text-slate-600">{formatDay(s.startDate, 'day')}</td>
                      <td>{who(s, false)}{s.personType !== 'player' && s.personRole ? <span className="text-slate-500"> ({s.personRole})</span> : null}</td>
                      <td>{teamCell(s.teamId)}</td>
                      <td className="!whitespace-normal">{s.infraction}</td>
                      <td>{gameCell(s.incident, s.teamId, false)}</td>
                      <td>{s.lengthText}</td>
                      <td className="!pr-5"><StateBadge state={s.state} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </Page>
  );
}
