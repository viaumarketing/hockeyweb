import Link from 'next/link';
import { and, count, eq } from 'drizzle-orm';
import { AlertTriangle, CalendarCheck, CalendarDays, Shuffle, Sparkles } from 'lucide-react';
import { db } from '@/db';
import { homeDates, venues } from '@/db/schema';
import { CheckAll, SeasonSelect } from '@/components/office/client';
import { ScheduleTabs } from '@/components/office/ScheduleTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { DAYS_LONG, formatDay, formatTime, todayIn } from '@/lib/dates';
import { seasonTeamList } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { officeAdmin, officeSeason } from '@/lib/office/context';
import { replaceableGames } from '@/lib/office/games';
import { homeDateSummary, planRow, previewSchedule, readGenParams } from '@/lib/office/schedule';
import { normalizeMatchups, splitText, teamNeeds, type Matchups } from '@/lib/office/schedule-gen';
import { createSchedule } from './actions';

export const metadata = { title: 'Schedule builder' };

const WEEK = [1, 2, 3, 4, 5, 6, 0];

function searchString(sp: Record<string, string | string[] | undefined>, over: Record<string, string | null> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (k in over || v == null) continue;
    for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  }
  for (const [k, v] of Object.entries(over)) if (v != null) p.set(k, v);
  return p.toString();
}

export default async function ScheduleBuilderPage({ params, searchParams }: PageProps<'/office/[league]/schedule'>) {
  const slug = (await params).league;
  const sp = await searchParams;
  const o = await officeAdmin(slug);
  const b = o.base;
  const [season, seasons] = await Promise.all([officeSeason(o, sp.season), listSeasons(o.league.id)]);
  const header = <PageHeader title="Schedule builder" subtitle="Generate a season of games, preview it with every clash marked, then create it in one go." />;
  if (!season) {
    return (
      <>
        {header}
        <Empty icon={<CalendarDays />} title="Create a season first" action={<ButtonLink href={`${b}/seasons`}>Seasons</ButtonLink>}>
          The schedule builder fills a season with games.
        </Empty>
      </>
    );
  }

  const today = todayIn(o.league.timezone);
  const teamList = await seasonTeamList(o.league.id, season.id);
  const settings = o.league.settings;
  const p = readGenParams(sp, {
    teamIds: teamList.filter(t => t.active).map(t => t.id),
    startDate: season.startDate && season.startDate > today ? season.startDate : today,
    time: typeof settings.defaultGameTime === 'string' && /^\d{2}:\d{2}$/.test(settings.defaultGameTime) ? settings.defaultGameTime : '19:30',
    matchups: normalizeMatchups(settings.scheduleMatchups as Partial<Record<keyof Matchups, unknown>> | undefined),
  });
  if (!sp.end && season.endDate && !sp.go) p.endDate = season.endDate;
  const go = !!sp.go;
  const [preview, replaceable, venueRows, [hd]] = await Promise.all([
    go ? previewSchedule(o.league, season, p) : Promise.resolve(null),
    replaceableGames(o.league.id, season.id, p.gameType),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)),
    db.select({ n: count() }).from(homeDates).where(and(eq(homeDates.leagueId, o.league.id), eq(homeDates.seasonId, season.id))),
  ]);
  const venueName = new Map(venueRows.map(v => [v.id, v.name]));
  const tm = new Map(teamList.map(t => [t.id, t]));
  const chosen = teamList.filter(t => p.teamIds.includes(t.id));
  const genTeams = chosen.map(t => ({ id: t.id, divisionId: t.divisionId }));
  const needs = [...teamNeeds(genTeams, p.matchups).values()];
  const perTeam = needs.length ? [Math.min(...needs.map(n => n.games)), Math.max(...needs.map(n => n.games))] : [0, 0];
  const divisions = [...new Set(teamList.map(t => t.divisionName ?? ''))];
  const hasDivisions = teamList.some(t => t.divisionId);
  const summary = p.mode === 'homedates' ? homeDateSummary(genTeams, await homeDatesTeams(o.league.id, season.id), p.matchups) : [];
  const conflictIdx = preview ? preview.games.flatMap((g, i) => (g.conflicts.length ? [i] : [])) : [];
  const byDate = new Map<string, NonNullable<typeof preview>['games']>();
  for (const g of preview?.games ?? []) byDate.set(g.date, [...(byDate.get(g.date) || []), g]);
  const here = `${b}/schedule?${searchString(sp)}`;
  const typeLabel = p.gameType === 'exhibition' ? 'exhibition' : 'regular-season';

  return (
    <>
      {header}
      <ScheduleTabs base={b} seasonId={season.isCurrent ? null : season.id} active="generate" />
      <div className="mb-4"><SeasonSelect seasons={seasons} value={season.id} /></div>

      <form action={`${b}/schedule`} className="space-y-6">
        {!season.isCurrent && <input type="hidden" name="season" value={season.id} />}
        <input type="hidden" name="seed" value={p.seed} />
        <Card>
          <CardHeader title="1 · How games get their dates" />
          <CardBody className="grid gap-3 sm:grid-cols-2">
            <ModeOption name="mode" value="nights" checked={p.mode === 'nights'} title="League game nights" text="Games go on the weekdays you pick, at the times you set, round by round." />
            <ModeOption
              name="mode"
              value="homedates"
              checked={p.mode === 'homedates'}
              title="Teams’ home dates"
              text={`Each team’s booked ice times get a visitor. ${Number(hd?.n ?? 0) ? `${hd!.n} home dates entered.` : 'No home dates entered yet.'}`}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="2 · Teams and matchups" action={<CheckAll prefix="team" label="All teams" />} />
          <CardBody className="space-y-5">
            {teamList.length < 2 ? (
              <Notice tone="warning">This season has fewer than two teams. Add teams to the season on the <Link className="link" href={`${b}/seasons/${season.id}`}>season page</Link>.</Notice>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {divisions.map(dv => (
                  <fieldset key={dv} className="space-y-1.5">
                    {hasDivisions && <legend className="eyebrow mb-1">{dv || 'No division'}</legend>}
                    {teamList.filter(t => (t.divisionName ?? '') === dv).map(t => (
                      <label key={t.id} className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="checkbox" name="team" value={t.id} defaultChecked={p.teamIds.includes(t.id)} className="size-4 accent-[var(--brand)]" />
                        <span className={t.active ? 'font-medium text-slate-800' : 'text-slate-500'}>{t.city} {t.name}{t.active ? '' : ' (inactive)'}</span>
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
            )}
            <div className="grid gap-4 border-t border-slate-100 pt-4 md:grid-cols-2">
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium text-slate-800">Who plays whom</legend>
                <label className="flex items-center gap-2 text-sm">
                  <input type="radio" name="mm" value="all" defaultChecked={p.matchups.mode === 'all'} className="accent-[var(--brand)]" />
                  Every pair meets
                  <Input name="mall" type="number" min={1} max={12} defaultValue={p.matchups.all} className="h-8 !w-16" aria-label="Times every pair meets" />
                  times
                </label>
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  <input type="radio" name="mm" value="division" defaultChecked={p.matchups.mode === 'division'} className="accent-[var(--brand)]" />
                  Division rivals meet
                  <Input name="mdiv" type="number" min={0} max={12} defaultValue={p.matchups.div} className="h-8 !w-16" aria-label="Times division rivals meet" />
                  times, other teams
                  <Input name="moth" type="number" min={0} max={12} defaultValue={p.matchups.other} className="h-8 !w-16" aria-label="Times teams in other divisions meet" />
                  times
                </label>
                {!hasDivisions && p.matchups.mode === 'division' && <p className="text-xs text-amber-700">No divisions in this season: every pair counts as division rivals.</p>}
              </fieldset>
              <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
                <p className="font-semibold">{perTeam[0] === perTeam[1] ? `${perTeam[0]} games a team` : `${perTeam[0]}–${perTeam[1]} games a team`}</p>
                <p className="mt-1 text-slate-500">
                  {p.matchups.mode === 'all'
                    ? `Each pair: ${splitText(p.matchups.all)}.`
                    : `Division rivals: ${splitText(p.matchups.div)}. Others: ${splitText(p.matchups.other)}.`}
                </p>
                <p className="mt-1 text-xs text-slate-500">Odd numbers are balanced across the season: each team gets as close to half at home as it can.</p>
              </div>
            </div>
          </CardBody>
        </Card>

        {p.mode === 'homedates' && (
          <Card>
            <CardHeader title="Home dates" subtitle="Each team needs a home date for each home game." />
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead><tr><th>Team</th><th className="num">Home dates</th><th className="num">Home games needed</th><th>State</th></tr></thead>
                <tbody>
                  {summary.map(s => (
                    <tr key={s.teamId}>
                      <td className="font-medium">{tm.get(s.teamId)?.city} {tm.get(s.teamId)?.name}</td>
                      <td className="num">{s.have}</td>
                      <td className="num">{s.need ? (s.need.homeMin === s.need.homeMax ? s.need.homeMin : `${s.need.homeMin}–${s.need.homeMax}`) : '–'}</td>
                      <td>
                        {s.state === 'ok' && <Badge tone="green">Enough</Badge>}
                        {s.state === 'short' && <Badge tone="amber">Short</Badge>}
                        {s.state === 'extra' && <Badge tone="blue">Extra dates</Badge>}
                        {s.state === 'none' && <Badge tone="red">None</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CardBody className="py-3 text-sm">
              <Link className="link" href={`${b}/schedule/home-dates?season=${season.id}`}>Enter or import home dates</Link>
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader
            title="3 · Game nights"
            subtitle={p.mode === 'homedates' ? 'Only used for league game nights: with home dates, games go on the dates the teams entered.' : 'Rounds go on these days, in order, skipping the blackout dates.'}
          />
          <CardBody className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium text-slate-800">
                First game date
                <Input name="start" type="date" defaultValue={p.startDate} className="mt-1.5" required />
              </label>
              <label className="block text-sm font-medium text-slate-800">
                Last date <span className="font-normal text-slate-500">(optional)</span>
                <Input name="end" type="date" defaultValue={p.endDate ?? ''} className="mt-1.5" />
                <span className="mt-1 block text-xs font-normal text-slate-500">Set it to spread the rounds evenly up to that date.</span>
              </label>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-slate-800">Game days and start times</legend>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {WEEK.map(d => (
                  <div key={d} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
                    <label className="flex flex-1 cursor-pointer items-center gap-2 text-sm font-medium">
                      <input type="checkbox" name="day" value={d} defaultChecked={p.days.includes(d)} className="size-4 accent-[var(--brand)]" />
                      {DAYS_LONG[d]}
                    </label>
                    <Input name={`t${d}`} type="time" defaultValue={p.times[d]} className="h-8 !w-32 shrink-0" aria-label={`${DAYS_LONG[d]} start time`} />
                  </div>
                ))}
              </div>
            </fieldset>
            <label className="block text-sm font-medium text-slate-800">
              Blackout dates <span className="font-normal text-slate-500">(no games)</span>
              <Textarea name="skip" defaultValue={p.skip.join(', ')} rows={2} className="mt-1.5 min-h-0" placeholder="2026-12-24, 2026-12-25, 2027-01-01" />
              <span className="mt-1 block text-xs font-normal text-slate-500">Holidays and tournament weekends, separated by commas or one per line.</span>
            </label>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="4 · Options" />
          <CardBody className="flex flex-wrap items-end gap-x-8 gap-y-4">
            <label className="block text-sm font-medium text-slate-800">
              Game type
              <Select name="type" defaultValue={p.gameType} className="mt-1.5 !w-48">
                <option value="regular">Regular season</option>
                <option value="exhibition">Exhibition</option>
              </Select>
            </label>
            <label className="flex max-w-md cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" name="replace" value="1" defaultChecked={p.replace} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span>
                <span className="font-medium text-slate-800">Replace the unplayed {typeLabel} games</span>
                <span className="block text-slate-500">
                  {replaceable.length ? `${replaceable.length} unplayed game${replaceable.length === 1 ? '' : 's'} without a scoresheet would be removed first.` : 'There are none to replace.'}
                </span>
              </span>
            </label>
            <SubmitButton name="go" value="1" icon={<Sparkles className="size-4" aria-hidden />} className="ml-auto">Preview the schedule</SubmitButton>
          </CardBody>
        </Card>
      </form>

      {preview && (
        <section id="preview" className="mt-8 space-y-5" aria-label="Preview">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-extrabold uppercase tracking-tight">Preview</h2>
              {!preview.error && (
                <p className="text-sm text-slate-600">
                  {preview.games.length} games
                  {preview.games.length > 0 && ` · ${formatDay(preview.games[0].date, 'medium')} to ${formatDay(preview.games.at(-1)!.date, 'medium')}`}
                  {preview.replacing > 0 && ` · replaces ${preview.replacing} unplayed`}
                </p>
              )}
            </div>
            <ButtonLink href={`${b}/schedule?${searchString(sp, { seed: String(p.seed + 1) })}#preview`} variant="secondary" size="sm" icon={<Shuffle className="size-4" aria-hidden />}>
              Try another draw
            </ButtonLink>
          </div>

          {preview.error && <Notice tone="danger" title="Nothing to preview">{preview.error}</Notice>}
          {preview.warnings.length > 0 && (
            <Notice tone="warning" title="Check these">
              <ul className="list-disc space-y-0.5 pl-5">{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul>
            </Notice>
          )}

          {preview.games.length > 0 && (
            <>
              <Card>
                <CardHeader title="Home and away" subtitle="Games per team in this plan" />
                <div className="overflow-x-auto">
                  <table className="data-table">
                    <thead><tr><th>Team</th><th className="num">Games</th><th className="num">Home</th><th className="num">Away</th><th className="num">Target</th></tr></thead>
                    <tbody>
                      {preview.balance.map(r => {
                        const off = r.need && (r.games !== r.need.games || r.home < r.need.homeMin || r.home > r.need.homeMax);
                        return (
                          <tr key={r.teamId}>
                            <td className="font-medium">{tm.get(r.teamId)?.city} {tm.get(r.teamId)?.name}</td>
                            <td className="num">{r.games}</td>
                            <td className="num">{r.home}</td>
                            <td className="num">{r.away}</td>
                            <td className="num">
                              {r.need ? `${r.need.games} (${r.need.homeMin === r.need.homeMax ? r.need.homeMin : `${r.need.homeMin}–${r.need.homeMax}`} home)` : '–'}
                              {off && <AlertTriangle className="ml-1 inline size-3.5 text-amber-600" aria-label="Off target" />}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card>
                <CardHeader title="Create it" />
                <CardBody>
                  <form action={createSchedule.bind(null, slug, season.id)} className="flex flex-wrap items-center gap-4">
                    <input type="hidden" name="plan" value={JSON.stringify(preview.games.map(planRow))} />
                    <input type="hidden" name="conflicts" value={JSON.stringify(conflictIdx)} />
                    <input type="hidden" name="type" value={p.gameType} />
                    <input type="hidden" name="replace" value={p.replace ? '1' : '0'} />
                    <input type="hidden" name="mm" value={p.matchups.mode} />
                    <input type="hidden" name="mdiv" value={p.matchups.div} />
                    <input type="hidden" name="moth" value={p.matchups.other} />
                    <input type="hidden" name="mall" value={p.matchups.all} />
                    <input type="hidden" name="back" value={here} />
                    {conflictIdx.length > 0 && (
                      <label className="flex cursor-pointer items-center gap-2 text-sm">
                        <input type="checkbox" name="skipConflicts" value="1" className="size-4 accent-[var(--brand)]" />
                        Leave out the {conflictIdx.length} game{conflictIdx.length === 1 ? '' : 's'} with a clash
                      </label>
                    )}
                    <SubmitButton
                      icon={<CalendarCheck className="size-4" aria-hidden />}
                      pendingText="Creating…"
                      confirm={preview.replacing
                        ? `Remove ${preview.replacing} unplayed games, then create ${preview.games.length} games?`
                        : `Create ${preview.games.length} games in ${season.name}?`}
                    >
                      Create {preview.games.length} games
                    </SubmitButton>
                  </form>
                </CardBody>
              </Card>

              <Card>
                <CardHeader title="The games" subtitle={conflictIdx.length ? `${conflictIdx.length} with a clash, marked in amber` : 'No clashes with the games already scheduled'} />
                <div className="max-h-[40rem] overflow-auto">
                  <table className="data-table">
                    <thead className="sticky top-0 z-10">
                      <tr><th>Date</th><th>Time</th><th>Visitors</th><th>Home</th><th>Venue</th><th>Clash</th></tr>
                    </thead>
                    <tbody>
                      {[...byDate.entries()].map(([date, list]) => list.map((g, i) => (
                        <tr key={g.key} className={g.conflicts.length ? 'bg-amber-50' : undefined}>
                          <td className="font-medium">{i === 0 ? formatDay(date, 'medium') : ''}</td>
                          <td>{formatTime(g.time)}</td>
                          <td>{tm.get(g.awayTeamId)?.abbr}</td>
                          <td>{tm.get(g.homeTeamId)?.abbr}</td>
                          <td className="max-w-48 truncate">{g.venueName || (g.venueId ? venueName.get(g.venueId) : '') || '–'}</td>
                          <td className="!whitespace-normal text-xs text-amber-800">{g.conflicts.join('; ')}</td>
                        </tr>
                      )))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )}
        </section>
      )}
    </>
  );
}

function ModeOption({ name, value, checked, title, text }: { name: string; value: string; checked: boolean; title: string; text: string }) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-xl border border-slate-200 p-4 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/30">
      <input type="radio" name={name} value={value} defaultChecked={checked} className="mt-1 accent-[var(--brand)]" />
      <span>
        <span className="block font-semibold text-slate-900">{title}</span>
        <span className="mt-0.5 block text-sm text-slate-600">{text}</span>
      </span>
    </label>
  );
}

async function homeDatesTeams(leagueId: number, seasonId: number): Promise<{ teamId: number }[]> {
  return db.select({ teamId: homeDates.teamId }).from(homeDates).where(and(eq(homeDates.leagueId, leagueId), eq(homeDates.seasonId, seasonId)));
}
