import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ClipboardList, Hourglass, Trash2, UserMinus } from 'lucide-react';
import { FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PillLinks } from '@/components/ui/Tabs';
import { formatDay, localParts, todayIn } from '@/lib/dates';
import { leaguePlayers, leagueTeams, rosterIndex } from '@/lib/hockey/queries';
import { adminOffice, idOf } from '@/lib/people/context';
import { entriesOf, getList, leagueLists, type EntryView } from '@/lib/people/lists';
import { bornText, LIST_KIND_HINT, LIST_KINDS, POSITIONS } from '@/lib/people/movement-text';
import { currentSeasonId } from '@/lib/people/trades';
import { checkWaiver, whenText, yearsOld } from '@/lib/people/waiver-rule';
import { leagueRule } from '@/lib/people/waivers';
import { one } from '@/lib/site/params';
import { addEntry, deleteList, releaseEntry, saveEntryNotes, saveList } from '../../actions';
import { ListForm } from '../ListForm';

export async function generateMetadata({ params }: PageProps<'/office/[league]/movement/lists/[id]'>): Promise<Metadata> {
  const p = await params;
  const o = await adminOffice(p.league);
  const id = idOf(p.id);
  const l = id ? await getList(o.league.id, id) : null;
  return { title: l?.name ?? 'Player list' };
}

export default async function ListPage({ params, searchParams }: PageProps<'/office/[league]/movement/lists/[id]'>) {
  const p = await params;
  const o = await adminOffice(p.league);
  const { league } = o;
  const id = idOf(p.id);
  const list = id ? await getList(league.id, id) : null;
  if (!list) notFound();
  const sp = await searchParams;
  const [teams, lists, rule, seasonId, people] = await Promise.all([
    leagueTeams(league.id), leagueLists(league.id), leagueRule(league), currentSeasonId(league.id), leaguePlayers(league.id),
  ]);
  const asked = idOf(one(sp.team));
  const teamId = asked && teams.has(asked) ? asked : null;
  const entries = await entriesOf(league.id, list.id, teamId);
  const counts = lists.find(l => l.id === list.id)?.counts ?? new Map<number, number>();
  const roster = seasonId ? await rosterIndex(league.id, seasonId) : new Map();
  const full = (tid: number) => { const t = teams.get(tid); return t ? `${t.city} ${t.name}`.trim() : 'A team since deleted'; };
  const active = [...teams.values()].filter(t => t.active || counts.has(t.id));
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
          {!e.waiver && (
            <form action={releaseEntry.bind(null, slug, e.id)} className="shrink-0">
              <SubmitButton size="sm" variant="secondary" icon={<UserMinus className="size-3.5" />}
                confirm={check?.applies ? `Release ${e.name}? ${check.text}: the player goes on waivers and other teams may claim them.` : `Release ${e.name} from the ${full(e.teamId)} ${list.name}?`}>
                {check?.applies ? 'Put on waivers' : 'Release'}
              </SubmitButton>
            </form>
          )}
        </div>
        <details className="mt-1.5">
          <summary className="cursor-pointer text-sm font-medium text-slate-600 hover:text-slate-900">Notes{check?.applies && !e.waiver ? ' and release at once' : ''}…</summary>
          <form action={saveEntryNotes.bind(null, slug, e.id)} className="mt-2 flex flex-wrap items-center gap-2">
            <Input name="currentTeam" defaultValue={e.currentTeam ?? ''} placeholder="Plays for (team now)" aria-label="Plays for" maxLength={80} className="!h-9 min-w-0 flex-1 basis-40" />
            <Input name="notes" defaultValue={e.notes ?? ''} placeholder="Notes" aria-label="Notes" maxLength={500} className="!h-9 min-w-0 flex-[2] basis-56" />
            <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
          </form>
          {check?.applies && !e.waiver && (
            <form action={releaseEntry.bind(null, slug, e.id)} className="mt-2">
              <input type="hidden" name="skip" value="on" />
              <SubmitButton size="sm" variant="ghost" confirm={`Release ${e.name} at once, without waivers?`}>Release at once, without waivers</SubmitButton>
            </form>
          )}
        </details>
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
      <PillLinks
        className="mb-6"
        items={[
          { href: here, label: `All teams (${[...counts.values()].reduce((s, n) => s + n, 0)})`, active: !teamId },
          ...active.map(t => ({ href: `${here}?team=${t.id}`, label: `${t.abbr || t.name} (${counts.get(t.id) ?? 0}${list.maxSize ? `/${list.maxSize}` : ''})`, active: teamId === t.id })),
        ]}
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          {groups.length === 0 ? (
            <Card>
              <Empty className="py-12" icon={<ClipboardList />} title={teamId ? `Nobody on the ${full(teamId)} list` : 'Nobody on this list yet'}>
                Add players with the form beside this list{teamId ? '' : ', a team at a time'}.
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
          <Card>
            <CardHeader title="Add a player" />
            <CardBody>
              <StateForm action={addEntry.bind(null, slug, list.id)} className="grid gap-4" fieldPrefix="add-">
                <SelectField name="teamId" label="Team" value={teamId ?? active[0]?.id ?? ''} options={active.map(t => ({ value: t.id, label: `${t.city} ${t.name}` }))} />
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
                <FormFooter className="mt-0">
                  <SubmitButton pendingText="Adding…">Add to the list</SubmitButton>
                </FormFooter>
              </StateForm>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="List settings" />
            <CardBody>
              <ListForm action={saveList.bind(null, slug, list.id)} list={list} submit="Save the settings" fieldPrefix="set-" />
              <form action={deleteList.bind(null, slug, list.id)} className="mt-4 border-t border-slate-100 pt-4">
                <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-3.5" />}
                  confirm={`Delete ${list.name} and every player on it? Their waivers end too. This can’t be undone.`}>Delete the list</SubmitButton>
              </form>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
