import Link from 'next/link';
import { notFound } from 'next/navigation';
import { and, asc, eq, ilike, notInArray, or, sql } from 'drizzle-orm';
import { Download, Eye, Save, Search, UserPlus } from 'lucide-react';
import { db } from '@/db';
import { players, rosterEntries, teams } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { ActionForm } from '@/components/office/ActionForm';
import { CsvFileInput, SearchAsYouType, SeasonSelect, UnsavedGuard } from '@/components/office/client';
import { CheckField, ConfirmWarnings, SelectField, TextAreaField, TextField } from '@/components/office/fields';
import { RosterImportPreview } from '@/components/office/ImportPreview';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardBody, CardFooter, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { ageOn } from '@/lib/dates';
import { apGamesPlayed, apGamesText } from '@/lib/hockey/ap-games';
import { POSITIONS, ROSTER_STATUSES, ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { isOverage, rosterProblems, seasonStartYear } from '@/lib/hockey/roster-rules';
import { leagueTeams, teamRoster } from '@/lib/hockey/queries';
import { listSeasons } from '@/lib/leagues';
import { office, officeSeason, qs, requireTeam, toId } from '@/lib/office/context';
import { limitsApply, limitsSummary } from '@/lib/office/roster-limits';
import { ROSTER_EXPORT_HEADER } from '@/lib/office/roster-read';
import { OFF_ROSTER, rosterLocked, rosterWarnings } from '@/lib/office/rosters';
import { words } from '@/lib/text';
import { addNewPlayer, addPlayerToRoster, importRoster, saveRosterTable } from './actions';
import { ImportLimitNotice } from './ImportLimitNotice';

export const metadata = { title: 'Roster' };

const GROUPS: { key: string; label: string; test: (p: string) => boolean }[] = [
  { key: 'F', label: 'Forwards', test: p => !['D', 'G'].includes(p) },
  { key: 'D', label: 'Defence', test: p => p === 'D' },
  { key: 'G', label: 'Goalies', test: p => p === 'G' },
];

export default async function RosterPage({ params, searchParams }: PageProps<'/office/[league]/teams/[id]/roster'>) {
  const [{ league: slug, id }, sp] = await Promise.all([params, searchParams]);
  const o = await office(slug);
  const teamId = toId(id);
  if (!teamId) notFound();
  requireTeam(o, teamId);
  const [[team], seasonsList, season, tm] = await Promise.all([
    db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1),
    listSeasons(o.league.id),
    officeSeason(o, sp.season),
    leagueTeams(o.league.id),
  ]);
  if (!team) notFound();
  const b = `${o.base}/teams/${team.id}`;
  const tabs = (
    <TabLinks
      className="mb-6"
      items={[
        { href: b, label: 'Team' },
        { href: `${b}/roster`, label: 'Roster', active: true },
        { href: `${b}/sponsors`, label: 'Sponsors' },
        { href: `${o.base}/games?team=${team.id}`, label: 'Games' },
      ]}
    />
  );
  const header = (
    <PageHeader
      crumbs={[{ href: `${o.base}/teams`, label: 'Teams' }, { href: b, label: `${team.city} ${team.name}` }, { label: 'Roster' }]}
      title={<span className="flex items-center gap-3"><TeamLogo team={team} size={44} />Roster</span>}
      subtitle={season ? `${team.city} ${team.name} · ${season.name}` : `${team.city} ${team.name}`}
      actions={season ? (
        <>
          <SeasonSelect seasons={seasonsList} value={season.id} />
          <a href={`${b}/roster.csv?season=${season.id}`} className={buttonClass('secondary', 'sm')}><Download className="size-4" /> CSV</a>
        </>
      ) : undefined}
    />
  );
  if (!season) {
    return (
      <>
        {header}
        {tabs}
        <Empty title="No season yet">Rosters belong to a season. {o.isAdmin ? <Link className="link" href={`${o.base}/seasons`}>Create a season</Link> : 'Ask the league office to create one.'}</Empty>
      </>
    );
  }

  const roster = await teamRoster(o.league.id, season.id, team.id);
  const locked = rosterLocked(o, season);
  const on = roster.filter(r => !OFF_ROSTER.includes(r.status));
  const off = roster.filter(r => OFF_ROSTER.includes(r.status));
  const warnings = rosterWarnings(roster.map(r => ({ number: r.number, status: r.status, letter: r.letter, position: r.player.position, name: `${r.player.firstName} ${r.player.lastName}` })));
  // the league's roster limits (the current season and the ones to come)
  const limits = o.league.rules.roster;
  const startYear = seasonStartYear(season);
  const checkLimits = limitsApply(o.league, season);
  const overLimits = checkLimits
    ? rosterProblems(roster.map(r => ({ playerId: r.player.id, position: r.player.position, birthdate: r.player.birthdate, isImport: r.player.isImport, status: r.status })), limits, startYear)
    : [];
  const overage = (birthdate: string | null) => !!limits.overageAge && isOverage(birthdate, startYear, limits.overageAge);
  const find = qs(sp.find).trim().slice(0, 60);
  const results = find.length >= 2 && !locked
    ? await db.select({
      id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position, birthdate: players.birthdate,
      teamId: sql<number | null>`(select ${rosterEntries.teamId} from ${rosterEntries} where ${rosterEntries.playerId} = ${players.id} and ${rosterEntries.seasonId} = ${season.id} and ${rosterEntries.status} not in ('released', 'traded') order by ${rosterEntries.id} desc limit 1)`,
    }).from(players)
      .where(and(eq(players.leagueId, o.league.id), or(ilike(players.searchName, `%${words(find)}%`), ilike(players.lastName, `${find}%`)),
        notInArray(players.id, on.length ? on.map(r => r.player.id) : [0])))
      .orderBy(asc(players.lastName), asc(players.firstName)).limit(12)
    : [];
  const otherTeams = [...tm.values()].filter(t => t.id !== team.id && t.active);
  // affiliate players: games played for the team this season, against the league's limit
  const apLimit = o.league.rules.apGameLimit;
  const apGames = on.some(r => r.status === 'ap') ? await apGamesPlayed(db, { seasonId: season.id, teamIds: [team.id] }) : new Map<string, number>();

  const row = (r: (typeof roster)[number]) => {
    const p = r.player;
    const age = ageOn(p.birthdate);
    return (
      <tr key={r.rosterId}>
        <td className="w-20">
          <input type="hidden" name="row" value={r.rosterId} />
          <Input name={`number_${r.rosterId}`} defaultValue={r.number ?? ''} inputMode="numeric" maxLength={2} aria-label={`${p.firstName} ${p.lastName} number`} className="h-9 !w-16 text-center" disabled={!!locked} />
        </td>
        <td>
          <Link href={`${o.base}/players/${p.id}`} className="flex items-center gap-2.5">
            <Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={32} />
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-900 hover:underline">{p.lastName}, {p.firstName}</span>
                {p.isImport && <Badge tone="blue">Import</Badge>}
                {overage(p.birthdate) && <Badge tone="amber">Overage</Badge>}
              </span>
              <span className="block text-xs text-slate-500">{[POSITIONS[p.position] || p.position, p.shoots ? `${p.position === 'G' ? 'catches' : 'shoots'} ${p.shoots}` : null, age != null ? `${age} yrs` : null].filter(Boolean).join(' · ')}</span>
            </span>
          </Link>
        </td>
        <td>
          <Select name={`status_${r.rosterId}`} defaultValue={r.status} aria-label="Status" className="h-9 min-w-36" disabled={!!locked}>
            {ROSTER_STATUSES.filter(s => s !== 'traded' || r.status === 'traded').map(s => <option key={s} value={s}>{ROSTER_STATUS_LABEL[s]}</option>)}
          </Select>
          {r.status === 'ap' && (() => {
            const n = apGames.get(`${team.id}:${p.id}`) ?? 0;
            return <span className={apLimit && n >= apLimit ? 'mt-1 block text-xs font-semibold text-amber-700' : 'mt-1 block text-xs text-slate-500'}>{apGamesText(n, apLimit)}</span>;
          })()}
        </td>
        <td>
          <Select name={`letter_${r.rosterId}`} defaultValue={r.letter ?? ''} aria-label={`${p.firstName} ${p.lastName}: captain or assistant captain`} className="h-9 w-auto min-w-40" disabled={!!locked}>
            <option value="">–</option>
            <option value="C">C · Captain</option>
            <option value="A">A · Assistant</option>
          </Select>
        </td>
        <td className="text-center">
          <input type="checkbox" name={`rookie_${r.rosterId}`} defaultChecked={r.rookie} aria-label={`${p.firstName} ${p.lastName} is a rookie this season`} className="size-4 accent-[var(--brand)]" disabled={!!locked} />
        </td>
        {o.isAdmin && (
          <td>
            <Select name={`move_${r.rosterId}`} defaultValue="" aria-label={`Move ${p.firstName} ${p.lastName} to another team`} className="h-9 min-w-36">
              <option value="">Stay</option>
              {otherTeams.map(t => <option key={t.id} value={t.id}>Move to {t.abbr}</option>)}
            </Select>
          </td>
        )}
        <td className="text-center">
          <input type="checkbox" name={`remove_${r.rosterId}`} aria-label={`Remove ${p.firstName} ${p.lastName}`} className="size-4 accent-red-600" disabled={!!locked} />
        </td>
      </tr>
    );
  };

  return (
    <>
      {header}
      {tabs}
      <div className="space-y-6">
        {locked && <Notice tone="info">{locked}</Notice>}
        {overLimits.length > 0 && (
          <Notice tone={limits.enforce === 'block' ? 'danger' : 'warning'} title="Over the league’s roster limits">
            <ul className="list-disc space-y-0.5 pl-5">
              {overLimits.map(x => <li key={x.kind}>{x.message.charAt(0).toUpperCase()}{x.message.slice(1)}.</li>)}
            </ul>
            <p className="mt-1.5">
              {limits.enforce === 'block'
                ? 'The league doesn’t allow going over: set players to Released or Inactive before adding anyone who counts.'
                : 'Set players to Released, Inactive or Affiliate (AP) to get back under.'}
              {o.isAdmin && <> <Link className="font-medium underline" href={`${o.base}/rules`}>Change the limits</Link></>}
            </p>
          </Notice>
        )}
        {warnings.length > 0 && (
          <div className="space-y-2">
            {warnings.map(w => <Notice key={w.text} tone={w.tone}>{w.text}</Notice>)}
          </div>
        )}

        <Card>
          <CardHeader
            title={`${on.length} player${on.length === 1 ? '' : 's'}`}
            subtitle={<>
              Change numbers, statuses, captains and rookies, then save once. Set Affiliate (AP) for a player called up from another team. Tick Remove for a player entered by mistake; set Released when a player leaves.
              {checkLimits && limitsSummary(limits) && <span className="mt-1 block">League limits: {limitsSummary(limits)}. Active, injured and suspended players count.</span>}
            </>}
          />
          {on.length ? (
            <form action={saveRosterTable.bind(null, slug, team.id, season.id)}>
              <UnsavedGuard />
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th><th>Player</th><th>Status</th><th>C / A</th><th className="text-center">Rookie</th>
                      {o.isAdmin && <th>Move</th>}
                      <th className="text-center">Remove</th>
                    </tr>
                  </thead>
                  {GROUPS.map(g => {
                    const list = on.filter(r => g.test(r.player.position));
                    if (!list.length) return null;
                    return (
                      <tbody key={g.key}>
                        <tr><td colSpan={o.isAdmin ? 7 : 6} className="!bg-slate-50 !py-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">{g.label} · {list.length}</td></tr>
                        {list.map(row)}
                      </tbody>
                    );
                  })}
                </table>
              </div>
              {!locked && (
                <CardFooter className="flex justify-end">
                  <SubmitButton icon={<Save className="size-4" />} pendingText="Saving…">Save roster</SubmitButton>
                </CardFooter>
              )}
            </form>
          ) : (
            <CardBody><Empty icon={<UserPlus />} title="Nobody on this roster yet">Add players below, one at a time or from a spreadsheet.</Empty></CardBody>
          )}
        </Card>

        {off.length > 0 && (
          <details className="card">
            <summary className="cursor-pointer px-5 py-3.5 text-sm font-semibold text-slate-700">Left the team this season ({off.length})</summary>
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {off.map(r => (
                <li key={r.rosterId} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                  <Link href={`${o.base}/players/${r.player.id}`} className="font-medium hover:underline">{r.player.firstName} {r.player.lastName}</Link>
                  <Badge>{ROSTER_STATUS_LABEL[r.status]}</Badge>
                </li>
              ))}
            </ul>
          </details>
        )}

        {!locked && (
          <div id="add" className="grid scroll-mt-6 gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Add a player from the league" subtitle="Players who played in the league before keep their stats." />
              <CardBody className="space-y-4">
                <form method="get" className="flex gap-2" role="search">
                  <input type="hidden" name="season" value={season.id} />
                  <SearchAsYouType name="find" defaultValue={find} placeholder="Start typing a name" aria-label="Search players by name" />
                  <button type="submit" className={buttonClass('secondary', 'md')}><Search className="size-4" /> Find</button>
                </form>
                {find.length >= 2 && (results.length ? (
                  <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {results.map(p => {
                      const elsewhere = p.teamId ? tm.get(Number(p.teamId)) : null;
                      return (
                        <li key={p.id}>
                          <form action={addPlayerToRoster.bind(null, slug, team.id, season.id)} className="flex flex-wrap items-center gap-2 px-3 py-2.5">
                            <input type="hidden" name="playerId" value={p.id} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold">{p.firstName} {p.lastName} <span className="font-normal text-slate-500">· {p.position}</span></span>
                              <span className="block truncate text-xs text-slate-500">{elsewhere ? `On the ${elsewhere.city} ${elsewhere.name} roster` : 'Not on a roster this season'}{p.birthdate ? ` · born ${p.birthdate}` : ''}</span>
                            </span>
                            <Input name="number" placeholder="#" inputMode="numeric" maxLength={2} aria-label="Number" className="h-9 !w-14 text-center" />
                            <Select name="status" defaultValue={elsewhere ? 'ap' : 'active'} aria-label="Status" className="h-9 w-auto">
                              <option value="active">Active</option>
                              <option value="ap">Affiliate (AP)</option>
                              <option value="injured">Injured</option>
                              <option value="inactive">Inactive</option>
                            </Select>
                            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                              <input type="checkbox" name="rookie" className="size-4 accent-[var(--brand)]" /> Rookie
                            </label>
                            <SubmitButton size="sm">Add</SubmitButton>
                          </form>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="text-sm text-slate-500">No player of the league matches “{find}”. Add them as a new player.</p>)}
              </CardBody>
            </Card>

            <Card>
              <CardHeader title="Add a new player" />
              <CardBody>
                <ActionForm action={addNewPlayer.bind(null, slug, team.id, season.id)}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <TextField name="firstName" label="First name" required maxLength={60} autoComplete="off" />
                    <TextField name="lastName" label="Last name" required maxLength={60} autoComplete="off" />
                  </div>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-2 2xl:grid-cols-4">
                    <SelectField name="position" label="Position" defaultValue="F">
                      {Object.entries(POSITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </SelectField>
                    <SelectField name="shoots" label="Shoots" defaultValue="">
                      <option value="">–</option><option value="L">Left</option><option value="R">Right</option>
                    </SelectField>
                    <TextField name="number" label="Number" inputMode="numeric" maxLength={2} />
                    <SelectField name="letter" label="C / A" defaultValue="">
                      <option value="">–</option><option value="C">C · Captain</option><option value="A">A · Assistant</option>
                    </SelectField>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-2 2xl:grid-cols-3">
                    <TextField name="birthdate" label="Birth date" type="date" />
                    <TextField name="hometown" label="Hometown" maxLength={80} />
                    <SelectField name="status" label="Status" defaultValue="active">
                      {ROSTER_STATUSES.filter(s => s !== 'traded' && s !== 'released').map(s => <option key={s} value={s}>{ROSTER_STATUS_LABEL[s]}</option>)}
                    </SelectField>
                  </div>
                  <CheckField name="rookie" label="Rookie this season" hint="Shown next to their name, and in the Rookies filter of the stats." />
                  <CheckField name="isImport" label="Import player" hint="Counts toward the league’s import limit." />
                  <ConfirmWarnings label="This is a different person: add them" />
                  <SubmitButton icon={<UserPlus className="size-4" />} pendingText="Adding…">Add to the roster</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          </div>
        )}

        {!locked && (
          <Card>
            <div id="import" className="scroll-mt-6" />
            <CardHeader title="Import from a spreadsheet" subtitle="Paste rows from Excel or Google Sheets, or choose a CSV file. You see what will happen before anything is saved." />
            <CardBody>
              <ActionForm action={importRoster.bind(null, slug, team.id, season.id)}>
                <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                  <TextAreaField
                    name="csv"
                    label="Roster"
                    rows={8}
                    spellCheck={false}
                    className="[&_textarea]:font-mono [&_textarea]:text-xs"
                    placeholder={`${ROSTER_EXPORT_HEADER.slice(0, 6).join(',')}\n17,Alex,Martin,C,L,2008-03-14`}
                  />
                  <div className="space-y-4">
                    <CsvFileInput target="csv" />
                    <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                      <p className="font-semibold text-slate-700">Columns it reads</p>
                      <p className="mt-1">#, First name, Last name (or Name), Position, Shoots, Birthdate, Hometown, Height, Weight, Status, Letter (C or A), Rookie (yes or no). Other columns are ignored. Players already in the league are matched by name (and birth date).</p>
                    </div>
                  </div>
                </div>
                <SubmitButton name="intent" value="preview" variant="secondary" icon={<Eye className="size-4" />} pendingText="Reading…">Preview</SubmitButton>
                <ImportLimitNotice />
                <RosterImportPreview />
              </ActionForm>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
