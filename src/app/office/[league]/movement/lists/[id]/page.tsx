import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRightLeft, ClipboardList, Hourglass, Trash2, UserMinus, UserPlus, UserRoundCheck } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { formatDay, localParts, todayIn } from '@/lib/dates';
import { leaguePlayers, leagueTeams, rosterIndex } from '@/lib/hockey/queries';
import { idOf, runsTeam, teamsOffice } from '@/lib/people/context';
import { canEditList } from '@/lib/people/list-edit';
import { entriesOf, getList, leagueLists, type EntryView } from '@/lib/people/lists';
import { bornText, LIST_KIND_HINT, LIST_KINDS, POSITIONS } from '@/lib/people/movement-text';
import { currentSeasonId } from '@/lib/people/trades';
import { checkWaiver, whenText, yearsOld } from '@/lib/people/waiver-rule';
import { leagueRule } from '@/lib/people/waivers';
import { one } from '@/lib/site/params';
import {
  addEntry, callUpListEntry, deleteList, importListEntries, linkListEntry, moveListEntry, releaseEntry, saveEntryNotes, saveList,
} from '../../actions';
import { ListForm } from '../ListForm';

export async function generateMetadata({ params }: PageProps<'/office/[league]/movement/lists/[id]'>): Promise<Metadata> {
  const p = await params;
  const o = await teamsOffice(p.league);
  const id = idOf(p.id);
  const l = id ? await getList(o.league.id, id) : null;
  return { title: l?.name ?? 'Player list' };
}

export default async function ListPage({ params, searchParams }: PageProps<'/office/[league]/movement/lists/[id]'>) {
  const p = await params;
  const o = await teamsOffice(p.league);
  const { league } = o;
  const id = idOf(p.id);
  const list = id ? await getList(league.id, id) : null;
  if (!list) notFound();
  const sp = await searchParams;
  const [teams, lists, rule, seasonId, people] = await Promise.all([
    leagueTeams(league.id), leagueLists(league.id), leagueRule(league), currentSeasonId(league.id), leaguePlayers(league.id),
  ]);
  const asked = idOf(one(sp.team));
  // a team manager sees their own team's part of the list
  const teamId = o.isAdmin ? (asked && teams.has(asked) ? asked : null) : asked && o.teamIds.includes(asked) ? asked : o.teamIds[0];
  const editable = o.isAdmin || canEditList(o, list, teamId!);
  const entries = await entriesOf(league.id, list.id, teamId);
  const counts = lists.find(l => l.id === list.id)?.counts ?? new Map<number, number>();
  const roster = seasonId ? await rosterIndex(league.id, seasonId) : new Map();
  const full = (tid: number) => { const t = teams.get(tid); return t ? `${t.city} ${t.name}`.trim() : 'A team since deleted'; };
  const active = [...teams.values()].filter(t => (o.isAdmin ? t.active || counts.has(t.id) : o.teamIds.includes(t.id)));
  const tz = league.timezone;
  const today = todayIn(tz);
  const slug = league.slug;
  const base = `${o.base}/movement`;
  const here = `${base}/lists/${list.id}`;
  const protectedList = list.kind === 'protected';

  // the players of the league, by the team they play for this season
  const byTeam = new Map<number, { id: number; name: string }[]>();
  const placed = new Set<number>();
  for (const [key, r] of roster) {
    if (r.status === 'released' || r.status === 'traded') continue;
    const [t, pid] = key.split(':').map(Number);
    const pl = people.get(pid);
    if (!pl || placed.has(pid)) continue;
    placed.add(pid);
    byTeam.set(t, [...(byTeam.get(t) ?? []), { id: pid, name: `${pl.lastName}, ${pl.firstName}${pl.position ? ` (${pl.position})` : ''}` }]);
  }
  const others = [...people.values()].filter(pl => !placed.has(pl.id)).map(pl => ({ id: pl.id, name: `${pl.lastName}, ${pl.firstName}` }));
  const sortName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

  const groups = teamId ? [{ teamId, rows: entries }] : active.map(t => ({ teamId: t.id, rows: entries.filter(e => e.teamId === t.id) })).filter(g => g.rows.length);

  const row = (e: EntryView) => {
    const check = protectedList ? checkWaiver({ birthdate: e.birthdate, hometown: e.hometown }, rule, today) : null;
    const canEdit = canEditList(o, list, e.teamId);
    const details = [
      e.position,
      e.birthdate ? `born ${bornText(e.birthdate)} (${yearsOld(e.birthdate, today)})` : null,
      e.hometown,
      e.currentTeam ? `plays for ${e.currentTeam}` : null,
    ].filter(Boolean).join(' · ');
    return (
      <li key={e.id} className="px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
              {e.name}
              {e.external && <Badge tone="neutral">Not in the league yet</Badge>}
              {e.waiver && (
                <Link href={`${base}/waivers/${e.waiver.id}`}>
                  <Badge tone="amber"><Hourglass className="mr-1 size-3" aria-hidden />{e.waiver.status === 'on' ? `On waivers until ${whenText(e.waiver.clearsAt, tz)}` : 'Claims to decide'}</Badge>
                </Link>
              )}
            </p>
            {details && <p className="text-sm text-slate-600">{details}</p>}
            {e.notes && <p className="mt-0.5 whitespace-pre-line text-sm text-slate-700">{e.notes}</p>}
            <p className="mt-0.5 text-xs text-slate-500">Added {formatDay(localParts(e.addedAt, tz).date, 'medium')}{e.addedByName ? ` by ${e.addedByName}` : ''}</p>
          </div>
          {!e.waiver && canEdit && (
            <form action={releaseEntry.bind(null, slug, e.id)} className="shrink-0">
              <SubmitButton size="sm" variant="secondary" icon={<UserMinus className="size-3.5" />}
                confirm={check?.applies ? `Release ${e.name}? ${check.text}: the player goes on waivers and other teams may claim them.` : `Release ${e.name} from the ${full(e.teamId)} ${list.name}?`}>
                {check?.applies ? 'Put on waivers' : 'Release'}
              </SubmitButton>
            </form>
          )}
        </div>
        {(canEdit || (runsTeam(o, e.teamId) && seasonId && !e.waiver)) && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-sm font-medium text-slate-600 hover:text-slate-900">{canEdit ? 'Notes and more' : 'More'}…</summary>
          {canEdit && (
            <form action={saveEntryNotes.bind(null, slug, e.id)} className="mt-2 flex flex-wrap items-center gap-2">
              <Input name="currentTeam" defaultValue={e.currentTeam ?? ''} placeholder="Plays for (team now)" aria-label="Plays for" maxLength={80} className="!h-9 min-w-0 flex-1 basis-40" />
              <Input name="notes" defaultValue={e.notes ?? ''} placeholder="Notes" aria-label="Notes" maxLength={500} className="!h-9 min-w-0 flex-[2] basis-56" />
              <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
            </form>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {seasonId && !e.waiver && runsTeam(o, e.teamId) && (
              <form action={callUpListEntry.bind(null, slug, e.id)} className="flex items-center gap-2">
                <Input name="number" placeholder="#" aria-label="Sweater number (optional)" maxLength={3} inputMode="numeric" className="!h-9 w-16" />
                <SubmitButton size="sm" variant="secondary" icon={<UserPlus className="size-3.5" />}
                  confirm={`Put ${e.name} on the ${full(e.teamId)} roster this season as an affiliate player (AP)?`}>Call up as AP</SubmitButton>
              </form>
            )}
            {e.external && canEdit && (
              <form action={linkListEntry.bind(null, slug, e.id)}>
                <SubmitButton size="sm" variant="ghost" icon={<UserRoundCheck className="size-3.5" />}
                  confirm={`Add ${e.name} to the league's players? They get a player profile; the list keeps them.`}>Create a player profile</SubmitButton>
              </form>
            )}
          </div>
          {o.isAdmin && !e.waiver && (
            <form action={moveListEntry.bind(null, slug, e.id)} className="mt-2 flex flex-wrap items-center gap-2">
              <Select name="toTeamId" aria-label="Move to team" defaultValue="" className="!h-9 w-52">
                <option value="" disabled>Move to another team…</option>
                {[...teams.values()].filter(t => t.active && t.id !== e.teamId).map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
              </Select>
              <SubmitButton size="sm" variant="ghost" icon={<ArrowRightLeft className="size-3.5" />}>Move</SubmitButton>
            </form>
          )}
          {check?.applies && !e.waiver && o.isAdmin && (
            <form action={releaseEntry.bind(null, slug, e.id)} className="mt-2">
              <input type="hidden" name="skip" value="on" />
              <SubmitButton size="sm" variant="ghost" confirm={`Release ${e.name} at once, without waivers?`}>Release at once, without waivers</SubmitButton>
            </form>
          )}
        </details>
        )}
      </li>
    );
  };

  return (
    <>
      <PageHeader
        eyebrow={LIST_KINDS[list.kind] ?? 'List'}
        title={list.name}
        crumbs={[{ href: base, label: 'Trades, waivers & lists' }, { href: `${base}/lists`, label: 'Player lists' }, { label: list.name }]}
        subtitle={list.description || LIST_KIND_HINT[list.kind]}
      />
      {!editable && (
        <Notice tone="info" className="mb-6" title={list.locked ? 'The league has locked this list' : 'The league keeps this list'}>
          You can see your team’s players{seasonId ? ' and call them up' : ''}. Ask the league to add or release a player.
        </Notice>
      )}
      {o.isAdmin && <PillLinks
        className="mb-6"
        items={[
          { href: here, label: `All teams (${[...counts.values()].reduce((s, n) => s + n, 0)})`, active: !teamId },
          ...active.map(t => ({ href: `${here}?team=${t.id}`, label: `${t.abbr || t.name} (${counts.get(t.id) ?? 0}${list.maxSize ? `/${list.maxSize}` : ''})`, active: teamId === t.id })),
        ]}
      />}
      {!o.isAdmin && active.length > 1 && <PillLinks
        className="mb-6"
        items={active.map(t => ({ href: `${here}?team=${t.id}`, label: `${t.abbr || t.name} (${counts.get(t.id) ?? 0}${list.maxSize ? `/${list.maxSize}` : ''})`, active: teamId === t.id }))}
      />}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {groups.length === 0 ? (
            <Card>
              <Empty className="py-12" icon={<ClipboardList />} title={teamId ? `Nobody on the ${full(teamId)} list` : 'Nobody on this list yet'}>
                {editable ? `Add players with the form beside this list${teamId ? '' : ', a team at a time'}.` : 'Nobody is on it yet.'}
              </Empty>
            </Card>
          ) : groups.map(g => (
            <Card key={g.teamId}>
              <CardHeader
                title={full(g.teamId)}
                subtitle={`${counts.get(g.teamId) ?? 0}${list.maxSize ? ` of ${list.maxSize}` : ''} player${(counts.get(g.teamId) ?? 0) === 1 ? '' : 's'}`}
                action={!teamId ? <Link href={`${here}?team=${g.teamId}`} className="text-sm font-medium text-brand hover:underline">Only this team</Link> : undefined}
              />
              <ul className="divide-y divide-slate-100">{g.rows.map(row)}</ul>
            </Card>
          ))}
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {editable && <Card>
            <CardHeader title="Add a player" />
            <CardBody>
              <StateForm action={addEntry.bind(null, slug, list.id)} className="grid gap-4" fieldPrefix="add-">
                {active.length > 1
                  ? <SelectField name="teamId" label="Team" value={teamId ?? active[0]?.id ?? ''} options={active.map(t => ({ value: t.id, label: `${t.city} ${t.name}` }))} />
                  : <input type="hidden" name="teamId" value={teamId ?? active[0]?.id ?? ''} />}
                <SelectField name="playerId" label="A player of the league" value="">
                  <option value="">Someone not in the league yet (below)</option>
                  {active.filter(t => byTeam.has(t.id)).map(t => (
                    <optgroup key={t.id} label={`${t.city} ${t.name}`}>
                      {byTeam.get(t.id)!.sort(sortName).map(pl => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                    </optgroup>
                  ))}
                  {others.length > 0 && (
                    <optgroup label="Not on a roster this season">
                      {others.sort(sortName).map(pl => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                    </optgroup>
                  )}
                </SelectField>
                <fieldset className="grid gap-3 rounded-lg border border-slate-200 p-3">
                  <legend className="px-1 text-sm font-medium text-slate-700">Or someone not in the league yet</legend>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <TextField name="firstName" label="First name" maxLength={60} autoComplete="off" />
                    <TextField name="lastName" label="Last name" maxLength={60} autoComplete="off" />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <SelectField name="position" label="Position" value="" options={[{ value: '', label: '—' }, ...POSITIONS.map(x => ({ value: x, label: x }))]} />
                    <TextField name="birthdate" label="Born" type="date" className="sm:col-span-2" />
                  </div>
                  <TextField name="hometown" label="Hometown" maxLength={80} placeholder="Kemptville, ON" hint={protectedList && rule.on ? 'The waiver rule looks at the hometown and age.' : undefined} />
                </fieldset>
                <TextField name="currentTeam" label="Plays for now" maxLength={80} placeholder="Ottawa Valley U18" />
                <TextAreaField name="notes" label="Notes" rows={2} maxLength={500} />
                {o.isAdmin && list.maxSize && <CheckField name="force" label="Over the limit" hint={`Add the player even when the team already has ${list.maxSize}.`} />}
                <FormFooter className="mt-0">
                  <SubmitButton pendingText="Adding…">Add to the list</SubmitButton>
                </FormFooter>
              </StateForm>
            </CardBody>
          </Card>}

          {editable && <Card>
            <CardHeader title="Import from a spreadsheet" subtitle="A CSV file with first_name and last_name columns (or name), and position, birthdate, hometown, current_team and notes when you have them. A player of the league with the same name is added as that player." />
            <CardBody>
              <StateForm action={importListEntries.bind(null, slug, list.id)} className="grid gap-4" fieldPrefix="imp-">
                {active.length > 1
                  ? <SelectField name="teamId" label="Team" value={teamId ?? active[0]?.id ?? ''} options={active.map(t => ({ value: t.id, label: `${t.city} ${t.name}` }))} />
                  : <input type="hidden" name="teamId" value={teamId ?? active[0]?.id ?? ''} />}
                <input type="file" name="file" accept=".csv,text/csv" aria-label="Spreadsheet (CSV)" className="block w-full text-sm text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-medium" />
                <FormFooter className="mt-0">
                  <SubmitButton variant="secondary" pendingText="Importing…">Import the players</SubmitButton>
                </FormFooter>
              </StateForm>
            </CardBody>
          </Card>}

          {o.isAdmin && <Card>
            <CardHeader title="List settings" />
            <CardBody>
              <ListForm action={saveList.bind(null, slug, list.id)} list={list} submit="Save the settings" fieldPrefix="set-" />
              <form action={deleteList.bind(null, slug, list.id)} className="mt-4 border-t border-slate-100 pt-4">
                <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-3.5" />}
                  confirm={`Delete ${list.name} and every player on it? Their waivers end too. This can’t be undone.`}>Delete the list</SubmitButton>
              </form>
            </CardBody>
          </Card>}
        </div>
      </div>
    </>
  );
}
