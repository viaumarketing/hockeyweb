import Link from 'next/link';
import { notFound } from 'next/navigation';
import { asc, count, eq, sql } from 'drizzle-orm';
import { Copy, Save, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { divisions, games, playoffSeries, rosterEntries, seasonTeams } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { ActionForm } from '@/components/office/ActionForm';
import { CheckAll } from '@/components/office/client';
import { CheckField, TextField } from '@/components/office/fields';
import { PlayoffFormatEditor } from '@/components/office/PlayoffFormatEditor';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { leagueTeams, standingsFor } from '@/lib/hockey/queries';
import { normalizeFormat, planPlayoffs } from '@/lib/hockey/playoffs';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, toId } from '@/lib/office/context';
import { leagueSeason } from '@/lib/office/rosters';
import { copyAlignment, deleteSeason, saveAlignment, savePlayoffFormat, saveSeason } from '../actions';

export const metadata = { title: 'Season' };

export default async function SeasonPage({ params }: PageProps<'/office/[league]/seasons/[id]'>) {
  const { league: slug, id } = await params;
  const o = await officeAdmin(slug);
  const season = await leagueSeason(o.league.id, toId(id));
  if (!season) notFound();
  const [tm, divs, align, perTeam, [gameCount], [rosterCount], [started], seasonsList, standings] = await Promise.all([
    leagueTeams(o.league.id),
    db.select().from(divisions).where(eq(divisions.leagueId, o.league.id)).orderBy(asc(divisions.sortOrder), asc(divisions.name)),
    db.select().from(seasonTeams).where(eq(seasonTeams.seasonId, season.id)),
    db.execute<{ team_id: number; n: number }>(sql`select team_id, count(*)::int as n from (
      select home_team_id as team_id from games where season_id = ${season.id} and game_type = 'regular' and status <> 'cancelled'
      union all select away_team_id from games where season_id = ${season.id} and game_type = 'regular' and status <> 'cancelled') t group by team_id`),
    db.select({ n: count() }).from(games).where(eq(games.seasonId, season.id)),
    db.select({ n: count() }).from(rosterEntries).where(eq(rosterEntries.seasonId, season.id)),
    db.select({ n: count() }).from(playoffSeries).where(eq(playoffSeries.seasonId, season.id)),
    listSeasons(o.league.id),
    standingsFor(o.league, season.id),
  ]);
  const aligned = new Map(align.map(a => [a.teamId, a]));
  const games_ = new Map(perTeam.rows.map(p => [Number(p.team_id), Number(p.n)]));
  const teamsList = [...tm.values()].sort((a, b) => Number(aligned.has(b.id)) - Number(aligned.has(a.id)) || Number(b.active) - Number(a.active) || `${a.city} ${a.name}`.localeCompare(`${b.city} ${b.name}`));
  const format = normalizeFormat(season.playoffFormat);
  const plan = planPlayoffs(standings, format);
  const canDelete = !Number(gameCount?.n) && !Number(rosterCount?.n) && !season.isCurrent;
  const hasConferences = divs.some(d => d.conference);

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/seasons`, label: 'Seasons' }, { label: season.name }]}
        title={season.name}
        subtitle={season.isCurrent ? 'The current season: the league’s site shows it.' : 'A season the league’s site shows in its season menus.'}
        actions={season.isCurrent ? <Badge tone="green">Current</Badge> : undefined}
      />

      <div className="grid gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <ActionForm action={saveSeason.bind(null, slug, season.id)}>
                <TextField name="name" label="Name" defaultValue={season.name} required maxLength={60} />
                <div className="grid grid-cols-2 gap-3">
                  <TextField name="startDate" label="Starts" type="date" defaultValue={season.startDate ?? ''} />
                  <TextField name="endDate" label="Ends" type="date" defaultValue={season.endDate ?? ''} />
                </div>
                <TextField name="gamesPerTeam" label="Games per team" type="number" min={1} max={200} defaultValue={season.gamesPerTeam ?? ''} hint="Regular-season games each team plays: the standings count games left from it until the whole schedule is entered." />
                {!season.isCurrent && <CheckField name="isCurrent" label="Make it the current season" />}
                {season.isCurrent && <input type="hidden" name="isCurrent" value="on" />}
                <SubmitButton icon={<Save className="size-4" />}>Save details</SubmitButton>
              </ActionForm>
            </CardBody>
          </Card>
          {canDelete ? (
            <form action={deleteSeason.bind(null, slug, season.id)}>
              <SubmitButton variant="ghost" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete ${season.name}? It has no games or rosters.`}>Delete this season</SubmitButton>
            </form>
          ) : !season.isCurrent ? (
            <p className="px-1 text-xs text-slate-500">A season with games or rosters can’t be deleted.</p>
          ) : null}
        </div>

        <Card>
          <CardHeader
            title="Teams this season"
            subtitle={`${align.length} of ${tm.size} teams play. Games are this season’s regular-season games on the schedule.`}
          />
          {tm.size === 0 ? (
            <CardBody><p className="text-sm text-slate-500">The league has no teams yet. <Link className="link" href={`${o.base}/teams/new`}>Add a team</Link>.</p></CardBody>
          ) : (
            <form action={saveAlignment.bind(null, slug, season.id)}>
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th className="w-10"><CheckAll prefix="in_" label="All teams" hideLabel /></th>
                      <th>Team</th>
                      <th>Division</th>
                      <th className="num">Games{season.gamesPerTeam ? ` / ${season.gamesPerTeam}` : ''}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teamsList.map(t => {
                      const a = aligned.get(t.id);
                      const n = games_.get(t.id) ?? 0;
                      return (
                        <tr key={t.id}>
                          <td>
                            <input type="checkbox" name={`in_${t.id}`} defaultChecked={!!a} aria-label={`${t.city} ${t.name} plays this season`} className="size-4 accent-[var(--brand)]" />
                          </td>
                          <td>
                            <span className="flex items-center gap-2">
                              <TeamLogo team={t} size={24} />
                              <span className="font-medium">{t.city} {t.name}</span>
                              {!t.active && <Badge>Inactive</Badge>}
                            </span>
                          </td>
                          <td>
                            <Select name={`div_${t.id}`} defaultValue={a?.divisionId ?? ''} aria-label={`${t.name} division`} className="h-9 min-w-40">
                              <option value="">No division</option>
                              {divs.map(d => <option key={d.id} value={d.id}>{d.name}{d.conference ? ` (${d.conference})` : ''}</option>)}
                            </Select>
                          </td>
                          <td className={`num ${season.gamesPerTeam && n !== season.gamesPerTeam && a ? 'font-semibold text-amber-700' : ''}`}>{n}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <CardFooter className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-slate-500">Unticked teams don’t play this season. Divisions are kept per season.</span>
                <SubmitButton size="sm" icon={<Save className="size-4" />}>Save teams</SubmitButton>
              </CardFooter>
            </form>
          )}
          {seasonsList.length > 1 && (
            <form action={copyAlignment.bind(null, slug, season.id)} className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3 text-sm">
              <label htmlFor="copy-from" className="text-slate-600">Copy teams and divisions from</label>
              <Select id="copy-from" name="from" className="h-9 w-auto">
                {seasonsList.filter(s => s.id !== season.id).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
              <SubmitButton size="sm" variant="secondary" icon={<Copy className="size-4" />} confirm="Replace this season’s teams and divisions with the other season’s?">Copy</SubmitButton>
            </form>
          )}
        </Card>
      </div>

      <section id="playoffs" className="mt-6 grid scroll-mt-6 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Playoff format" subtitle="Used to draw the playoff line in the standings and to seed the playoffs." />
          <CardBody>
            {Number(started?.n) > 0 && (
              <Notice tone="info" className="mb-4">The playoffs have started. Changes here only rename later rounds and set their length.</Notice>
            )}
            <ActionForm action={savePlayoffFormat.bind(null, slug, season.id)}>
              <PlayoffFormatEditor format={format} rounds={plan.rounds} hasConferences={hasConferences} hasDivisions={divs.length > 0} />
              <SubmitButton icon={<Save className="size-4" />}>Save playoff format</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="If the season ended today" subtitle={`${plan.groups.reduce((n, g) => n + g.teams.length, 0)} teams, ${plan.totalRounds} round${plan.totalRounds === 1 ? '' : 's'}`} action={<Link href={`${o.base}/playoffs?season=${season.id}`} className="link text-sm">Playoffs</Link>} />
          <CardBody className="space-y-4">
            {plan.groups.length ? plan.groups.map(g => (
              <div key={g.name || 'league'}>
                {g.name && <h3 className="eyebrow mb-2">{g.name}</h3>}
                <ol className="space-y-1.5">
                  {g.teams.map(t => (
                    <li key={t.team.id} className="flex items-center gap-2 text-sm">
                      <span className="w-6 text-right font-semibold tabular-nums text-slate-500">{t.seed}</span>
                      <TeamLogo team={t.team} size={22} />
                      <span className="min-w-0 flex-1 truncate font-medium">{t.team.city} {t.team.name}</span>
                      <span className="hidden text-xs text-slate-500 sm:inline">{t.how}</span>
                      <span className="w-12 text-right tabular-nums text-slate-600">{t.row.pts} pts</span>
                    </li>
                  ))}
                </ol>
              </div>
            )) : <p className="text-sm text-slate-500">No team qualifies yet: the season needs teams in its standings.</p>}
          </CardBody>
        </Card>
      </section>
    </>
  );
}
