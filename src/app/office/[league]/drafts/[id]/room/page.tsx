// The draft room: the league office runs the draft (start, pause, the clock, skip, undo, finish)
// and can enter any pick; a team manager enters their team's pick when it's on the clock. The page
// updates by itself after every pick.
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ExternalLink, Pause, Play, RotateCcw, Search, Settings2, SkipForward, Timer, Undo2, Flag } from 'lucide-react';
import { ActionForm, FormField } from '@/components/admin/ActionForm';
import { ClockPanel, DraftBoard, RecentPicks, clockStamp } from '@/components/draft/Board';
import { PoolFilter, TurnAlert } from '@/components/draft/client';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { DRAFT_STATUS, DRAFT_TONE, mayPick, turnNote } from '@/lib/draft/logic';
import { draftBoard, getDraft, prospectPool, searchPlayers } from '@/lib/draft/read';
import { leagueAbsoluteUrl } from '@/lib/leagues';
import { canTeam, officeTeams, qs, toId } from '@/lib/office/context';
import { POSITIONS } from '@/lib/people/movement-text';
import { teamName, words } from '@/lib/text';
import { controlAction, pickAction, quickPickAction } from '../../actions';

export const metadata: Metadata = { title: 'Draft room' };

export default async function DraftRoomPage({ params, searchParams }: PageProps<'/office/[league]/drafts/[id]/room'>) {
  const [{ league: slug, id: rawId }, sp] = await Promise.all([params, searchParams]);
  const o = await officeTeams(slug);
  const id = toId(rawId);
  const d = id ? await getDraft(o.league.id, id) : null;
  if (!d) notFound();
  const q = qs(sp.q).slice(0, 60);
  const view = qs(sp.view) === 'team' ? 'team' : 'round';
  const [board, pool, hits, publicUrl] = await Promise.all([
    draftBoard(d), prospectPool(d.id), q ? searchPlayers(o.league.id, q) : Promise.resolve([]), d.public ? leagueAbsoluteUrl(o.league, `/draft/${d.slug}`) : null,
  ]);
  const cur = board.current;
  const onClock = !!cur && (d.status === 'live' || d.status === 'paused');
  const mine = !!cur && o.teamIds.includes(cur.teamId);
  const may = !!cur && mayPick(d.status, o.isAdmin, canTeam(o, cur.teamId));
  const myNext = o.isAdmin ? null : board.picks.find(k => !k.used && o.teamIds.includes(k.teamId));
  const stamp = clockStamp(board);
  const room = `${o.base}/drafts/${d.id}/room`;
  const forTeam = cur ? `for the ${teamName(cur.team)}` : '';

  const controls = o.isAdmin && (
    <form action={controlAction.bind(null, o.league.slug, d.id)} className="flex flex-wrap gap-2">
      {cur && <input type="hidden" name="pickId" value={cur.id} />}
      {(d.status === 'setup' || (d.status === 'complete' && board.totals.left > 0)) && (
        <SubmitButton name="do" value="start" icon={<Play />} confirm={d.status === 'complete' ? 'Open the draft again? The picks left go on.' : undefined}>
          {d.status === 'setup' ? 'Start the draft' : 'Open it again'}
        </SubmitButton>
      )}
      {d.status === 'live' && <SubmitButton name="do" value="pause" variant="secondary" icon={<Pause />}>Pause</SubmitButton>}
      {d.status === 'paused' && <SubmitButton name="do" value="start" icon={<Play />}>Resume</SubmitButton>}
      {onClock && d.pickSeconds && <SubmitButton name="do" value="restart" variant="secondary" icon={<Timer />}>Restart the clock</SubmitButton>}
      {onClock && <SubmitButton name="do" value="skip" variant="secondary" icon={<SkipForward />} confirm={`Skip this pick ${forTeam}? The next team goes on the clock.`}>Skip this pick</SubmitButton>}
      {board.last && d.status !== 'setup' && (
        <SubmitButton name="do" value="undo" variant="secondary" icon={<Undo2 />} confirm={`Undo pick ${board.last.overall}${board.last.playerName ? ` (${board.last.playerName})` : ''}?`}>Undo last pick</SubmitButton>
      )}
      {(d.status === 'live' || d.status === 'paused') && (
        <SubmitButton name="do" value="finish" variant="ghost" icon={<Flag />} confirm="Mark the draft complete? Picks not made stay empty.">Finish</SubmitButton>
      )}
    </form>
  );

  return (
    <>
      <PageHeader
        title={d.name}
        subtitle="Draft room"
        eyebrow={<Badge tone={DRAFT_TONE[d.status]}>{DRAFT_STATUS[d.status] ?? d.status}</Badge>}
        crumbs={[{ href: `${o.base}/drafts`, label: 'Draft' }, { label: d.name }]}
        actions={(
          <div className="flex flex-wrap gap-2">
            {o.isAdmin && <ButtonLink href={`${o.base}/drafts/${d.id}`} variant="secondary" icon={<Settings2 />}>Set up</ButtonLink>}
            {publicUrl && <ButtonLink href={publicUrl} variant="ghost" icon={<ExternalLink />} target="_blank" rel="noopener">Public board</ButtonLink>}
          </div>
        )}
      />
      <LiveRefresh topics={[`draft:${d.id}`]} events={['draft']} fallbackSec={d.status === 'live' ? 30 : d.status === 'complete' ? 0 : 90} />
      <TurnAlert mine={mine && d.status === 'live'} stamp={stamp} />

      {controls && <div className="mb-4">{controls}</div>}
      <Notice tone={mine && d.status === 'live' ? 'warning' : 'info'} className="mb-6">
        {turnNote({ status: d.status, isAdmin: o.isAdmin, mine, onClock })}
        {myNext && !mine && <> Your next pick: number {myNext.overall} (round {myNext.round}).</>}
      </Notice>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <ClockPanel board={board} mine={mine} />

          {may && cur && (
            <Card>
              <CardHeader title={`Pick ${cur.overall} ${forTeam}`} subtitle="Choose from the pool, or type in someone who isn’t in it." />
              <CardBody>
                <ActionForm key={cur.id} action={pickAction.bind(null, o.league.slug, d.id)} className="space-y-4" aria-label="Make the pick">
                  <input type="hidden" name="pickId" value={cur.id} />
                  <FormField name="prospectId" label="From the pool">
                    <Select id="prospectId" name="prospectId" defaultValue="">
                      <option value="">Choose a prospect…</option>
                      {pool.filter(p => !p.taken).map(p => (
                        <option key={p.id} value={p.id}>
                          {p.rank ? `${p.rank}. ` : ''}{p.lastName}, {p.firstName}{p.position ? ` · ${p.position}` : ''}{p.currentTeam ? ` · ${p.currentTeam}` : ''}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                  <fieldset className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-[minmax(0,2fr)_6rem_minmax(0,2fr)]">
                    <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Or someone not in the pool</legend>
                    <FormField name="name" label="First and last name"><Input id="name" name="name" maxLength={120} autoComplete="off" /></FormField>
                    <FormField name="position" label="Position">
                      <Select id="position" name="position" defaultValue=""><option value="">–</option>{POSITIONS.map(p => <option key={p} value={p}>{p}</option>)}</Select>
                    </FormField>
                    <FormField name="currentTeam" label="Plays for now"><Input id="currentTeam" name="currentTeam" maxLength={80} /></FormField>
                  </fieldset>
                  <SubmitButton pendingText="Saving…">Make the pick</SubmitButton>
                </ActionForm>
                <form action={room} className="mt-5 border-t border-slate-100 pt-4">
                  <label htmlFor="q" className="mb-1.5 block text-sm font-medium text-slate-800">Draft a player of the league</label>
                  <div className="flex gap-2">
                    <Input id="q" name="q" type="search" defaultValue={q} placeholder="Name" className="!h-9" />
                    <SubmitButton size="sm" variant="secondary" icon={<Search />}>Find</SubmitButton>
                  </div>
                </form>
                {q && (
                  <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {hits.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">No player found. <Link href={room} className="link">Clear</Link></li>}
                    {hits.map(h => (
                      <li key={h.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1">{h.firstName} {h.lastName} <span className="text-slate-500">· {h.position}{h.hometown ? ` · ${h.hometown}` : ''}</span></span>
                        <form action={quickPickAction.bind(null, o.league.slug, d.id)}>
                          <input type="hidden" name="pickId" value={cur.id} />
                          <input type="hidden" name="playerId" value={h.id} />
                          <SubmitButton size="xs" variant="secondary" confirm={`Draft ${h.firstName} ${h.lastName} ${forTeam}?`}>Draft</SubmitButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="Prospects" subtitle={`${pool.filter(p => !p.taken).length} still available`} />
            {pool.length === 0 ? <CardBody><p className="text-sm text-slate-500">The league hasn’t added prospects. Picks can still be typed in.</p></CardBody> : (
              <>
                <div className="border-b border-slate-100 px-5 py-3"><PoolFilter target="room-pool" hideTaken stamp={stamp} /></div>
                <div className="max-h-[32rem] overflow-auto">
                  <table id="room-pool" className="data-table w-full text-sm">
                    <thead><tr><th className="w-12 text-right">Rank</th><th>Name</th><th>Pos</th><th>Born</th><th>Plays for</th><th><span className="sr-only">Pick</span></th></tr></thead>
                    <tbody>
                      {pool.map(p => (
                        <tr key={p.id} data-search={words(`${p.firstName} ${p.lastName} ${p.hometown ?? ''} ${p.currentTeam ?? ''}`)} data-taken={p.taken ? '1' : '0'}>
                          <td className="text-right tabular-nums">{p.rank ?? ''}</td>
                          <td className="font-medium text-slate-900">
                            {p.firstName} {p.lastName}
                            {p.notes && <span className="block max-w-xs truncate text-xs font-normal text-slate-500">{p.notes}</span>}
                          </td>
                          <td>{p.position ?? ''}</td>
                          <td className="tabular-nums">{p.birthdate?.slice(0, 4) ?? ''}</td>
                          <td>{p.currentTeam ?? ''}</td>
                          <td className="whitespace-nowrap text-right">
                            {p.taken ? <Badge tone="green">#{p.taken.overall}</Badge> : may && cur && (
                              <form action={quickPickAction.bind(null, o.league.slug, d.id)}>
                                <input type="hidden" name="pickId" value={cur.id} />
                                <input type="hidden" name="prospectId" value={p.id} />
                                <SubmitButton size="xs" confirm={`Draft ${p.firstName} ${p.lastName} ${forTeam}?`}>Draft</SubmitButton>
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
        </div>

        <div className="space-y-6">
          <RecentPicks board={board} />
          <Card>
            <CardHeader title="Progress" />
            <CardBody className="space-y-1 text-sm text-slate-700">
              <p>{board.totals.made} picks made, {board.totals.passed} passed, {board.totals.left} to go.</p>
              {board.last && d.status !== 'setup' && <p className="flex items-center gap-1.5 text-slate-500"><RotateCcw className="size-3.5" aria-hidden /> Last: pick {board.last.overall}{board.last.playerName ? `, ${board.last.playerName}` : ' (passed)'}</p>}
            </CardBody>
          </Card>
        </div>
      </div>

      <h2 className="mb-3 mt-10 font-display text-xl font-bold text-slate-900">The board</h2>
      <TabLinks
        className="mb-4"
        items={[
          { href: room, label: 'By round', active: view === 'round' },
          { href: `${room}?view=team`, label: 'By team', active: view === 'team' },
        ]}
      />
      <DraftBoard board={board} view={view} playerHref={pid => `${o.base}/players/${pid}`} />
    </>
  );
}
