import Link from 'next/link';
import { and, asc, eq } from 'drizzle-orm';
import { CalendarDays, CalendarPlus, Eye, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { games, venues } from '@/db/schema';
import { ActionForm } from '@/components/office/ActionForm';
import { CheckAll, CsvFileInput, SeasonSelect } from '@/components/office/client';
import { RadioField, SelectField, TextAreaField, TextField } from '@/components/office/fields';
import { HomeDatesImportPreview } from '@/components/office/ImportPreview';
import { ScheduleTabs } from '@/components/office/ScheduleTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { DAYS_LONG, formatDay, formatTime } from '@/lib/dates';
import { seasonTeamList } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, officeSeason, toId } from '@/lib/office/context';
import { homeDatesFor, homeDateSummary } from '@/lib/office/schedule';
import { normalizeMatchups, type Matchups } from '@/lib/office/schedule-gen';
import { addHomeDatesAction, clearHomeDates, importHomeDates, removeHomeDates } from '../actions';

export const metadata = { title: 'Home dates' };

const STATE = {
  ok: { tone: 'green', label: 'Enough' },
  short: { tone: 'amber', label: 'Short' },
  extra: { tone: 'blue', label: 'Extra' },
  none: { tone: 'red', label: 'None yet' },
} as const;

export default async function HomeDatesPage({ params, searchParams }: PageProps<'/office/[league]/schedule/home-dates'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const b = o.base;
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  const header = (
    <PageHeader
      title="Schedule builder"
      subtitle="Home dates are the ice times each team has booked. The generator gives each one a visitor, keeping home and away even."
    />
  );
  if (!season) {
    return (
      <>
        {header}
        <Empty icon={<CalendarDays />} title="Create a season first" action={<ButtonLink href={`${b}/seasons`}>Seasons</ButtonLink>}>Home dates belong to a season.</Empty>
      </>
    );
  }

  const [teamList, dates, venueRows, booked] = await Promise.all([
    seasonTeamList(o.league.id, season.id),
    homeDatesFor(o.league.id, season.id),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
    db.select({ date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, status: games.status }).from(games)
      .where(and(eq(games.leagueId, o.league.id), eq(games.seasonId, season.id), eq(games.autoCancelled, false))),
  ]);
  const tm = new Map(teamList.map(t => [t.id, t]));
  const want = toId(sp.team);
  const team = want ? tm.get(want) ?? null : null;
  const matchups = normalizeMatchups(o.league.settings.scheduleMatchups as Partial<Record<keyof Matchups, unknown>> | undefined);
  const summary = homeDateSummary(teamList.filter(t => t.active).map(t => ({ id: t.id, divisionId: t.divisionId })), dates, matchups);
  const shown = team ? dates.filter(d => d.teamId === team.id) : dates;
  const gameOn = new Map<string, (typeof booked)[number]>();
  for (const g of booked) if (g.status !== 'cancelled') gameOn.set(`${g.date}:${g.homeTeamId}`, g);
  const seasonQ = season.isCurrent ? '' : `season=${season.id}&`;

  return (
    <>
      {header}
      <ScheduleTabs base={b} seasonId={season.isCurrent ? null : season.id} active="home-dates" />
      <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} /></div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="By team" subtitle={`Home games needed with the league’s matchups (${matchups.mode === 'all' ? `every pair ${matchups.all}×` : `division ${matchups.div}×, others ${matchups.other}×`}).`} />
            {summary.length ? (
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead><tr><th>Team</th><th className="num">Home dates</th><th className="num">Needed</th><th>State</th></tr></thead>
                  <tbody>
                    {summary.map(s => {
                      const t = tm.get(s.teamId);
                      return (
                        <tr key={s.teamId} className={team?.id === s.teamId ? 'bg-brand-soft/40' : undefined}>
                          <td><Link href={`${b}/schedule/home-dates?${seasonQ}team=${s.teamId}`} className="font-medium hover:underline">{t?.city} {t?.name}</Link></td>
                          <td className="num">{s.have}</td>
                          <td className="num">{s.need ? (s.need.homeMin === s.need.homeMax ? s.need.homeMin : `${s.need.homeMin}–${s.need.homeMax}`) : '–'}</td>
                          <td><Badge tone={STATE[s.state].tone}>{STATE[s.state].label}</Badge></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <CardBody><p className="text-sm text-slate-500">No active teams in this season.</p></CardBody>}
          </Card>

          <Card>
            <CardHeader
              title={team ? `${team.city} ${team.name}` : 'Every home date'}
              subtitle={`${shown.length} date${shown.length === 1 ? '' : 's'}`}
              action={team ? <Link href={`${b}/schedule/home-dates${season.isCurrent ? '' : `?season=${season.id}`}`} className="text-sm font-medium text-brand hover:underline">All teams</Link> : undefined}
            />
            {shown.length ? (
              <form action={removeHomeDates.bind(null, slug, season.id)}>
                {team && <input type="hidden" name="team" value={team.id} />}
                <div className="max-h-[32rem] overflow-auto">
                  <table className="data-table">
                    <thead className="sticky top-0 z-10">
                      <tr>
                        <th className="w-8"><CheckAll prefix="hd" label="Select all" hideLabel /></th>
                        <th>Date</th>{!team && <th>Team</th>}<th>Time</th><th>Venue</th><th>Game</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map(d => {
                        const g = gameOn.get(`${d.date}:${d.teamId}`);
                        return (
                          <tr key={d.id}>
                            <td><input type="checkbox" name="hd" value={d.id} aria-label={`Select ${formatDay(d.date, 'medium')}`} className="size-4 accent-[var(--brand)]" /></td>
                            <td className="font-medium">{formatDay(d.date, 'medium')}</td>
                            {!team && <td>{tm.get(d.teamId)?.abbr}</td>}
                            <td>{formatTime(d.time)}</td>
                            <td className="max-w-48 truncate">{d.venueName ?? <span className="text-slate-400">Home venue</span>}</td>
                            <td>
                              {g ? <Badge tone="green">vs {tm.get(g.awayTeamId)?.abbr ?? '?'}</Badge>
                                : d.opponentId ? <Badge tone="blue">wants {tm.get(d.opponentId)?.abbr ?? '?'}</Badge>
                                  : <span className="text-xs text-slate-400">Open</span>}
                              {d.notes && <span className="ml-2 text-xs text-slate-500">{d.notes}</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3">
                  <SubmitButton variant="secondary" size="sm" icon={<Trash2 className="size-4" aria-hidden />} confirm="Remove the ticked home dates? Games already created stay.">Remove ticked</SubmitButton>
                  {team && (
                    <SubmitButton
                      variant="ghost"
                      size="sm"
                      className="text-red-700 hover:bg-red-50"
                      formAction={clearHomeDates.bind(null, slug, season.id, team.id)}
                      confirm={`Remove all ${shown.length} of ${team.abbr}’s home dates? Games already created stay.`}
                    >
                      Remove all of {team.abbr}’s
                    </SubmitButton>
                  )}
                </div>
              </form>
            ) : (
              <CardBody>
                <Empty icon={<CalendarPlus />} title="No home dates yet">Add each team’s ice times with the form, or import them all from a spreadsheet.</Empty>
              </CardBody>
            )}
          </Card>

          <Card>
            <CardHeader title="Import home dates" subtitle="One row per date: Team, Date, Time, Venue, Opponent (if already agreed), Notes." />
            <CardBody>
              <ActionForm action={importHomeDates.bind(null, slug, season.id)}>
                <div className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                  <TextAreaField name="csv" label="Home dates" rows={7} spellCheck={false} className="[&_textarea]:font-mono [&_textarea]:text-xs" placeholder={'Team,Date,Time,Venue\nRAP,2027-01-08,7:30 PM,Memorial Arena'} />
                  <CsvFileInput target="csv" />
                </div>
                <SubmitButton name="intent" value="preview" variant="secondary" icon={<Eye className="size-4" aria-hidden />} pendingText="Reading…">Preview</SubmitButton>
                <HomeDatesImportPreview />
              </ActionForm>
            </CardBody>
          </Card>
        </div>

        <Card className="self-start">
          <CardHeader title="Add home dates" />
          <CardBody>
            <ActionForm action={addHomeDatesAction.bind(null, slug, season.id)}>
              <SelectField name="teamId" label="Team" defaultValue={team?.id ?? ''} required>
                <option value="">Pick a team…</option>
                {teamList.filter(t => t.active).map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
              </SelectField>
              <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium text-slate-800">Every week</legend>
                <RadioField name="how" value="weekly" label="Use these settings" defaultChecked />
                <SelectField name="weekday" label="On" defaultValue="5">
                  {[1, 2, 3, 4, 5, 6, 0].map(d => <option key={d} value={d}>{DAYS_LONG[d]}s</option>)}
                </SelectField>
                <div className="grid grid-cols-2 gap-2">
                  <TextField name="from" label="From" type="date" defaultValue={season.startDate} />
                  <TextField name="to" label="To" type="date" defaultValue={season.endDate} />
                </div>
                <TextField name="skip" label="Except" placeholder="2026-12-25, 2027-01-01" />
              </fieldset>
              <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3">
                <legend className="px-1 text-sm font-medium text-slate-800">Or a list</legend>
                <RadioField name="how" value="list" label="Use this list" />
                <TextAreaField name="dates" label="Dates" rows={4} placeholder={'2027-01-08\n2027-01-15 8:00 PM'} hint="One per line; a time after a date overrides the time below." />
              </fieldset>
              <TextField name="time" label="Start time" type="time" defaultValue={typeof o.league.settings.defaultGameTime === 'string' ? o.league.settings.defaultGameTime : '19:30'} />
              <TextField name="venueName" label="Venue" list="league-venues" maxLength={120} placeholder="Home venue" hint="Empty: the team’s home venue." />
              <datalist id="league-venues">{venueRows.map(v => <option key={v.id} value={v.name} />)}</datalist>
              <TextField name="notes" label="Notes" maxLength={200} />
              <SubmitButton icon={<CalendarPlus className="size-4" aria-hidden />}>Save home dates</SubmitButton>
            </ActionForm>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
