// Setting a draft up (league admins): the order and the picks, the prospect pool, the settings.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink, Link2Off, ListOrdered, Radio, Search, Trash2, UserPlus, Users } from 'lucide-react';
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { OrderEditor, PoolFilter } from '@/components/draft/client';
import { DraftForm } from '@/components/draft/DraftForm';
import { CsvFileInput } from '@/components/office/client';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { db } from '@/db';
import { DRAFT_STATUS, DRAFT_TONE, ORDER_TEXT, pickTimeText } from '@/lib/draft/logic';
import { draftBoard, getDraft, pickTrades, prospectPool, searchPlayers } from '@/lib/draft/read';
import { leagueTeams } from '@/lib/hockey/queries';
import { leagueAbsoluteUrl, listSeasons } from '@/lib/leagues';
import { officeAdmin, qs, toId } from '@/lib/office/context';
import { leagueLists } from '@/lib/people/lists';
import { POSITIONS } from '@/lib/people/movement-text';
import { teamName, words } from '@/lib/text';
import {
  addPlayerAction, addProspectAction, deleteDraftAction, importProspectsAction, orderAction, picksAction, prospectAction, reassignAction,
  updateDraftAction,
} from '../actions';

export const metadata: Metadata = { title: 'Set up the draft' };

type Tab = 'order' | 'prospects' | 'settings';

export default async function DraftSetupPage({ params, searchParams }: PageProps<'/office/[league]/drafts/[id]'>) {
  const [{ league: slug, id: rawId }, sp] = await Promise.all([params, searchParams]);
  const o = await officeAdmin(slug);
  const id = toId(rawId);
  const d = id ? await getDraft(o.league.id, id) : null;
  if (!d) notFound();
  const tab: Tab = (['order', 'prospects', 'settings'] as const).find(t => t === qs(sp.tab)) ?? 'order';
  const [board, teams, publicUrl] = await Promise.all([draftBoard(d), leagueTeams(o.league.id), d.public ? leagueAbsoluteUrl(o.league, `/draft/${d.slug}`) : null]);
  const used = board.totals.made + board.totals.passed;
  const tabHref = (t: Tab) => `${o.base}/drafts/${d.id}${t === 'order' ? '' : `?tab=${t}`}`;

  return (
    <>
      <PageHeader
        title={d.name}
        subtitle={[ORDER_TEXT[d.orderType], `${d.rounds} round${d.rounds === 1 ? '' : 's'}`, pickTimeText(d.pickSeconds)].join(' · ')}
        crumbs={[{ href: `${o.base}/drafts`, label: 'Draft' }, { label: d.name }]}
        eyebrow={<Badge tone={DRAFT_TONE[d.status]}>{DRAFT_STATUS[d.status] ?? d.status}</Badge>}
        actions={(
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={`${o.base}/drafts/${d.id}/room`} icon={<Radio />}>Draft room</ButtonLink>
            {publicUrl && <ButtonLink href={publicUrl} variant="secondary" icon={<ExternalLink />} target="_blank" rel="noopener">Public board</ButtonLink>}
          </div>
        )}
      />
      <TabLinks
        className="mb-6"
        items={[
          { href: tabHref('order'), label: 'Order & picks', active: tab === 'order', count: board.totals.picks || undefined },
          { href: tabHref('prospects'), label: 'Prospects', active: tab === 'prospects' },
          { href: tabHref('settings'), label: 'Settings', active: tab === 'settings' },
        ]}
      />
      {tab === 'order' && <OrderTab />}
      {tab === 'prospects' && <ProspectsTab />}
      {tab === 'settings' && <SettingsTab />}
    </>
  );

  async function OrderTab() {
    const editable = !used && d!.status !== 'complete';
    const owners = [...teams.values()].filter(t => t.active || board.picks.some(k => k.teamId === t.id));
    const traded = await pickTrades(db, board.picks.map(k => k.id));
    const slugId = [o.league.slug, d!.id] as const;
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Order" subtitle={d!.orderType === 'snake' ? 'Round 1. Even rounds go the other way.' : 'The same every round.'} />
          <CardBody>
            {editable ? (
              <form action={orderAction.bind(null, ...slugId)} className="space-y-4">
                <OrderEditor key={board.order.map(t => t.id).join(',')} teams={[...teams.values()].filter(t => t.active || board.order.some(x => x.id === t.id)).map(t => ({ id: t.id, label: teamName(t) }))} order={board.order.map(t => t.id)} />
                <div className="flex flex-wrap gap-2">
                  <SubmitButton name="how" value="manual" size="sm">Save this order</SubmitButton>
                  <SubmitButton name="how" value="standings" size="sm" variant="secondary" confirm="Set the order from the standings, last place first?">From the standings</SubmitButton>
                  <SubmitButton name="how" value="lottery" size="sm" variant="secondary" confirm="Draw the order at random? The current order is replaced.">Draw a lottery</SubmitButton>
                </div>
                <p className="text-xs text-slate-500">The picks follow the order until the first pick is made.</p>
              </form>
            ) : (
              <>
                <ol className="space-y-1.5">
                  {board.order.map((t, i) => (
                    <li key={t.id} className="flex items-center gap-2 text-sm"><span className="w-6 text-right font-semibold tabular-nums text-slate-400">{i + 1}</span>{teamName(t)}</li>
                  ))}
                </ol>
                <p className="mt-3 text-xs text-slate-500">Picks have been made, so the order is set. You can still give an unused pick to another team.</p>
              </>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Picks"
            subtitle={board.totals.picks ? `${board.totals.picks} picks · ${board.totals.made} made · ${board.totals.passed} passed` : undefined}
          />
          {board.picks.length === 0 ? (
            <CardBody>
              <Empty
                icon={<ListOrdered />}
                title="No picks yet"
                action={board.order.length ? <form action={picksAction.bind(null, ...slugId)}><SubmitButton size="sm">Make the picks</SubmitButton></form> : undefined}
              >
                {board.order.length ? `${board.order.length} teams × ${d!.rounds} rounds. They are also made when the draft starts.` : 'Set the order first.'}
              </Empty>
            </CardBody>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table w-full text-sm">
                <thead>
                  <tr><th className="w-14 text-right">#</th><th>Round</th><th>Belongs to</th><th>Pick</th></tr>
                </thead>
                <tbody>
                  {board.picks.map(k => {
                    const trade = traded.get(k.id);
                    return (
                      <tr key={k.id}>
                        <td className="text-right font-semibold tabular-nums">{k.overall}</td>
                        <td className="whitespace-nowrap text-slate-600">{k.round} · {k.pick}</td>
                        <td>
                          {!k.used && d!.status !== 'complete' && trade !== 'open' ? (
                            <form action={reassignAction.bind(null, o.league.slug, d!.id, k.id)} className="flex items-center gap-2">
                              <Select name="teamId" defaultValue={String(k.teamId)} aria-label={`Team for pick ${k.overall}`} className="!h-8 min-w-0 max-w-52 text-sm">
                                {owners.map(t => <option key={t.id} value={t.id}>{teamName(t)}</option>)}
                              </Select>
                              <SubmitButton size="xs" variant="secondary">Save</SubmitButton>
                            </form>
                          ) : teamName(k.team)}
                          {k.from && <span className="mt-0.5 block text-xs text-slate-500">From the {teamName(k.from)}</span>}
                          {trade === 'open' && <Badge tone="amber" className="mt-1">In a trade waiting for answers</Badge>}
                          {trade === 'approved' && <Badge tone="blue" className="mt-1">Traded</Badge>}
                        </td>
                        <td>{k.playerName ?? (k.skipped ? <Badge>Passed</Badge> : <span className="text-slate-400">–</span>)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    );
  }

  async function ProspectsTab() {
    const q = qs(sp.q).slice(0, 60);
    const [pool, hits] = await Promise.all([prospectPool(d!.id), q ? searchPlayers(o.league.id, q) : Promise.resolve([])]);
    const inPool = new Set(pool.map(p => p.playerId).filter(Boolean));
    const slugId = [o.league.slug, d!.id] as const;
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader title={`The pool · ${pool.length}`} subtitle="The players teams can draft. Teams can also type in someone who isn’t here." />
          {pool.length === 0 ? (
            <CardBody><Empty icon={<Users />} title="No prospects yet">Add them one by one or paste a list below.</Empty></CardBody>
          ) : (
            <>
              <div className="border-b border-slate-100 px-5 py-3"><PoolFilter target="pool" /></div>
              <div className="overflow-x-auto">
                <table id="pool" className="data-table w-full text-sm">
                  <thead>
                    <tr><th className="w-12 text-right">Rank</th><th>Name</th><th>Pos</th><th>Born</th><th>Hometown</th><th>Plays for</th><th>Drafted</th><th><span className="sr-only">Actions</span></th></tr>
                  </thead>
                  <tbody>
                    {pool.map(p => (
                      <tr key={p.id} data-search={words(`${p.firstName} ${p.lastName} ${p.hometown ?? ''} ${p.currentTeam ?? ''}`)} data-taken={p.taken ? '1' : '0'}>
                        <td className="text-right tabular-nums">{p.rank ?? ''}</td>
                        <td className="font-medium text-slate-900">
                          {p.playerId ? <Link href={`${o.base}/players/${p.playerId}`} className="link">{p.firstName} {p.lastName}</Link> : `${p.firstName} ${p.lastName}`}
                          {p.notes && <span className="block max-w-xs truncate text-xs font-normal text-slate-500">{p.notes}</span>}
                        </td>
                        <td>{p.position ?? ''}</td>
                        <td className="tabular-nums">{p.birthdate?.slice(0, 4) ?? ''}</td>
                        <td>{p.hometown ?? ''}</td>
                        <td>{p.currentTeam ?? ''}</td>
                        <td>{p.taken ? <Badge tone="green">#{p.taken.overall} · {teams.get(p.taken.teamId)?.abbr ?? teamName(teams.get(p.taken.teamId))}</Badge> : ''}</td>
                        <td className="whitespace-nowrap text-right">
                          {!p.taken && (
                            <form action={prospectAction.bind(null, ...slugId, p.id)} className="inline-flex gap-1">
                              {p.playerId && <SubmitButton name="do" value="unlink" size="xs" variant="ghost" icon={<Link2Off />} title="Not this player profile">Unlink</SubmitButton>}
                              <SubmitButton name="do" value="remove" size="xs" variant="ghost" icon={<Trash2 />} confirm={`Take ${p.firstName} ${p.lastName} out of the pool?`}>Remove</SubmitButton>
                            </form>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Add a prospect" />
            <CardBody>
              <ActionForm action={addProspectAction.bind(null, ...slugId)} className="space-y-4" aria-label="Add a prospect">
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField name="firstName" label="First name"><Input id="firstName" name="firstName" required maxLength={60} /></FormField>
                  <FormField name="lastName" label="Last name"><Input id="lastName" name="lastName" required maxLength={60} /></FormField>
                  <FormField name="position" label="Position">
                    <Select id="position" name="position" defaultValue=""><option value="">–</option>{POSITIONS.map(p => <option key={p} value={p}>{p}</option>)}</Select>
                  </FormField>
                  <FormField name="birthdate" label="Birth date"><Input id="birthdate" name="birthdate" type="date" /></FormField>
                  <FormField name="hometown" label="Hometown"><Input id="hometown" name="hometown" maxLength={80} /></FormField>
                  <FormField name="currentTeam" label="Plays for now"><Input id="currentTeam" name="currentTeam" maxLength={80} /></FormField>
                  <FormField name="rank" label="Rank" hint="Optional: your ranking, 1 is best."><Input id="rank" name="rank" type="number" min={1} className="w-28" /></FormField>
                  <FormField name="notes" label="Notes"><Input id="notes" name="notes" maxLength={500} /></FormField>
                </div>
                <SubmitButton size="sm" icon={<UserPlus />}>Add to the pool</SubmitButton>
              </ActionForm>
              <form action={tabHref('prospects').split('?')[0]} className="mt-6 border-t border-slate-100 pt-4">
                <input type="hidden" name="tab" value="prospects" />
                <label htmlFor="q" className="mb-1.5 block text-sm font-medium text-slate-800">Or a player of the league</label>
                <div className="flex gap-2">
                  <Input id="q" name="q" type="search" defaultValue={q} placeholder="Name" className="!h-9" />
                  <SubmitButton size="sm" variant="secondary" icon={<Search />}>Find</SubmitButton>
                </div>
              </form>
              {q && (
                <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {hits.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">No player found.</li>}
                  {hits.map(h => (
                    <li key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">{h.firstName} {h.lastName} <span className="text-slate-500">· {h.position}{h.birthdate ? ` · ${h.birthdate.slice(0, 4)}` : ''}</span></span>
                      {inPool.has(h.id) ? <Badge>In the pool</Badge> : (
                        <form action={addPlayerAction.bind(null, ...slugId, h.id)}><SubmitButton size="xs" variant="secondary">Add</SubmitButton></form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Paste a list" subtitle="A spreadsheet with a first row of headings." />
            <CardBody>
              <ActionForm action={importProspectsAction.bind(null, ...slugId)} className="space-y-4" aria-label="Import prospects">
                <FormField name="sheet" label="Rows" hint="Headings we know: Rank, First name, Last name (or Name), Position, Shoots, Birth date, Hometown, Current team, Height, Weight, Notes.">
                  <Textarea id="sheet" name="sheet" rows={8} className="font-mono text-xs" placeholder={'Rank,First name,Last name,Position,Birth date,Current team\n1,Sam,Reid,C,2011-03-04,Kingston Jr. Frontenacs'} />
                </FormField>
                <CsvFileInput target="sheet" />
                <SubmitButton size="sm">Add these prospects</SubmitButton>
                <p className="text-xs text-slate-500">People already in the pool are skipped. Prospects who match a player of the league are linked to their profile.</p>
              </ActionForm>
            </CardBody>
          </Card>
        </div>
      </div>
    );
  }

  async function SettingsTab() {
    const [seasons, lists] = await Promise.all([listSeasons(o.league.id), leagueLists(o.league.id)]);
    return (
      <div className="space-y-8">
        {used > 0 && <Notice tone="info">Picks have been made: the rounds and the kind of order can’t change now.</Notice>}
        <DraftForm
          action={updateDraftAction.bind(null, o.league.slug, d!.id)}
          draft={d}
          seasons={seasons}
          lists={lists}
          tz={o.league.timezone}
          sitePath={`/${o.league.slug}/draft/`}
        />
        <Card className="max-w-3xl border-red-200">
          <CardHeader title="Delete this draft" subtitle="Its picks and its prospect pool go too. Players already drafted stay on their team’s list." />
          <CardBody>
            {d!.status === 'live' ? <p className="text-sm text-slate-600">Pause or finish the draft before deleting it.</p> : (
              <form action={deleteDraftAction.bind(null, o.league.slug, d!.id)}>
                <SubmitButton variant="danger" size="sm" icon={<Trash2 />} confirm={`Delete ${d!.name}? This can’t be undone.`}>Delete the draft</SubmitButton>
              </form>
            )}
          </CardBody>
        </Card>
      </div>
    );
  }
}
