import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { and, desc, eq } from 'drizzle-orm';
import { ExternalLink, Save, Trash2, X } from 'lucide-react';
import { db } from '@/db';
import { players, rosterMoves } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { ActionForm } from '@/components/office/ActionForm';
import { CheckField, SelectField, TextField } from '@/components/office/fields';
import { PlayerForm } from '@/components/office/PlayerForm';
import { HistoryList } from '@/components/people/HistoryList';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay } from '@/lib/dates';
import { LETTER_LABEL, ROSTER_STATUSES, ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { leagueTeams, playerSeasons } from '@/lib/hockey/queries';
import { isOverage, seasonStartYear } from '@/lib/hockey/roster-rules';
import { getCurrentSeason } from '@/lib/leagues';
import { office, toId } from '@/lib/office/context';
import { playerHasGames, playerOnTeams } from '@/lib/office/rosters';
import { historyPage, NO_FILTER } from '@/lib/people/history';
import { deletePlayer, removeRosterMove, savePlayerSeason, updatePlayer } from '../actions';

export const metadata = { title: 'Player' };

const MOVE: Record<string, string> = { added: 'Added', ap: 'Called up (AP)', released: 'Released', moved: 'Moved' };

export default async function PlayerPage({ params }: PageProps<'/office/[league]/players/[id]'>) {
  const { league: slug, id } = await params;
  const o = await office(slug);
  const playerId = toId(id);
  if (!playerId) notFound();
  const [p] = await db.select().from(players).where(and(eq(players.id, playerId), eq(players.leagueId, o.league.id))).limit(1);
  if (!p) notFound();
  if (!o.isAdmin && !(await playerOnTeams(o.league.id, p.id, o.teamIds))) forbidden();
  const [history, tm, moves, played, log, current] = await Promise.all([
    playerSeasons(p.id),
    leagueTeams(o.league.id),
    db.select().from(rosterMoves).where(and(eq(rosterMoves.playerId, p.id), eq(rosterMoves.leagueId, o.league.id))).orderBy(desc(rosterMoves.date), desc(rosterMoves.id)).limit(20),
    o.isAdmin ? playerHasGames(p.id) : Promise.resolve(true),
    o.isAdmin ? historyPage(o.league, { ...NO_FILTER, player: p.id }, { limit: 6 }) : null,
    getCurrentSeason(o.league.id),
  ]);
  // what the league's roster limits count the player as this season
  const overageAge = o.league.rules.roster.overageAge;
  const overage = !!current && !!overageAge && isOverage(p.birthdate, seasonStartYear(current), overageAge);
  // this season's teams (a traded player has the old one too, marked Traded)
  const now = history.filter(h => h.isCurrent);

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/players`, label: 'Players' }, { label: `${p.firstName} ${p.lastName}` }]}
        title={(
          <span className="flex flex-wrap items-center gap-3">
            <Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={48} />{p.firstName} {p.lastName}
            {p.isImport && <Badge tone="blue">Import</Badge>}
            {overage && <Badge tone="amber">Overage</Badge>}
          </span>
        )}
        actions={<a href={`/${o.league.slug}/players/${p.id}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-sm">Public page <ExternalLink className="size-3.5" /></a>}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader title="Details" />
          <CardBody><PlayerForm action={updatePlayer.bind(null, slug, p.id)} player={p} submitLabel="Save player" importLocked={!o.isAdmin} /></CardBody>
        </Card>
        <div className="space-y-6">
          {now.length > 0 && (
            <Card>
              <CardHeader title={now[0].seasonName} subtitle="Status, captaincy and rookie" />
              <CardBody>
                <ActionForm action={savePlayerSeason.bind(null, slug, p.id, now[0].seasonId)}>
                  {now.map(h => {
                    const t = tm.get(h.teamId);
                    return (
                      <fieldset key={h.rosterId} className="space-y-3" disabled={!o.isAdmin && !o.teamIds.includes(h.teamId)}>
                        <legend className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900">
                          {t && <TeamLogo team={t} size={20} />}{t ? `${t.city} ${t.name}` : 'Team'}
                        </legend>
                        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3">
                          <TextField name={`number_${h.rosterId}`} label="Number" defaultValue={h.number ?? ''} inputMode="numeric" maxLength={2} />
                          <SelectField name={`status_${h.rosterId}`} label="Status" defaultValue={h.status}>
                            {ROSTER_STATUSES.filter(s => s !== 'traded' || h.status === 'traded').map(s => <option key={s} value={s}>{ROSTER_STATUS_LABEL[s]}</option>)}
                          </SelectField>
                        </div>
                        <SelectField name={`letter_${h.rosterId}`} label="Captaincy" defaultValue={h.letter ?? ''}>
                          <option value="">None</option>
                          <option value="C">{LETTER_LABEL.C} (C)</option>
                          <option value="A">{LETTER_LABEL.A} (A)</option>
                        </SelectField>
                      </fieldset>
                    );
                  })}
                  <CheckField name="rookie" label="Rookie this season" defaultChecked={now.some(h => h.rookie)} hint="Still a rookie when traded or called up." />
                  <SubmitButton icon={<Save className="size-4" />} pendingText="Saving…" className="w-full">Save</SubmitButton>
                </ActionForm>
              </CardBody>
            </Card>
          )}
          <Card>
            <CardHeader title="Rosters" />
            {history.length ? (
              <ul className="divide-y divide-slate-100">
                {history.map(h => {
                  const t = tm.get(h.teamId);
                  return (
                    <li key={h.rosterId} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                      {t && <TeamLogo team={t} size={24} />}
                      <span className="min-w-0 flex-1">
                        <Link href={`${o.base}/teams/${h.teamId}/roster?season=${h.seasonId}`} className="block truncate font-medium hover:underline">{t ? `${t.city} ${t.name}` : 'Team'}</Link>
                        <span className="block text-xs text-slate-500">{h.seasonName}{h.number ? ` · #${h.number}` : ''}{h.letter ? ` · ${LETTER_LABEL[h.letter] ?? h.letter}` : ''}{h.rookie ? ' · Rookie' : ''}</span>
                      </span>
                      {h.status !== 'active' && <Badge tone={h.status === 'ap' ? 'purple' : 'neutral'}>{ROSTER_STATUS_LABEL[h.status] ?? h.status}</Badge>}
                    </li>
                  );
                })}
              </ul>
            ) : <CardBody><p className="text-sm text-slate-500">Not on any roster yet.</p></CardBody>}
          </Card>
          {moves.length > 0 && (
            <Card>
              <CardHeader title="Moves" />
              <ul className="divide-y divide-slate-100">
                {moves.map(m => (
                  <li key={m.id} className="flex items-start gap-2 px-5 py-2.5 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{MOVE[m.kind] ?? m.kind}</span>
                      {' · '}{tm.get(m.teamId)?.abbr}{m.otherTeamId ? ` from ${tm.get(m.otherTeamId)?.abbr}` : ''}
                      <span className="block text-xs text-slate-500">{formatDay(m.date, 'medium')}</span>
                    </span>
                    {o.isAdmin && (
                      <form action={removeRosterMove.bind(null, slug, p.id, m.id)}>
                        <SubmitButton variant="ghost" size="sm" icon={<X className="size-4" aria-hidden />} aria-label="Take it off the Transactions page"
                          title="Take it off the Transactions page" confirm="Take this move off the league’s Transactions page? The roster doesn’t change." />
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {log && (
            <Card className="overflow-hidden">
              <CardHeader title="Change history" action={<Link href={`${o.base}/history?player=${p.id}`} className="text-sm font-medium text-brand hover:underline">Everything</Link>} />
              {log.saves.length ? <HistoryList saves={log.saves} tz={o.league.timezone} compact /> : <p className="px-5 py-4 text-sm text-slate-600">No changes recorded yet.</p>}
            </Card>
          )}
          {o.isAdmin && !played && (
            <form action={deletePlayer.bind(null, slug, p.id)}>
              <SubmitButton variant="ghost" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete ${p.firstName} ${p.lastName}? They have never played a game.`}>Delete this player</SubmitButton>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
