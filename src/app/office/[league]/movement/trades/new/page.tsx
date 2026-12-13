import type { Metadata } from 'next';
import { ArrowLeftRight, Check } from 'lucide-react';
import { BareCheck, BareInput, BareSelect, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { idOf, teamsOffice } from '@/lib/people/context';
import { currentSeasonId, teamAssets, type Assets } from '@/lib/people/trades';
import { createTrade } from '../../actions';

export const metadata: Metadata = { title: 'New trade' };

type T = { id: number; city: string; name: string; abbr: string | null; primaryColor: string | null; secondaryColor: string | null; logoKey: string | null };

function AssetRows({ from, kind, rows, others, two }: {
  from: T; kind: 'player' | 'pick' | 'list'; rows: { id: number; label: string; sub?: string | null }[]; others: T[]; two: boolean;
}) {
  return (
    <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
      {rows.map(r => {
        const name = `give:${from.id}:${kind}:${r.id}`;
        return (
          <li key={r.id} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
            {two ? (
              <BareCheck name={name} className="min-w-0 flex-1 py-1" label={<span className="min-w-0">{r.label}{r.sub && <span className="text-slate-500"> · {r.sub}</span>}</span>} />
            ) : (
              <>
                <span className="min-w-0 flex-1 text-sm text-slate-800">{r.label}{r.sub && <span className="text-slate-500"> · {r.sub}</span>}</span>
                <BareSelect name={name} label={`Where ${r.label} goes`} className="!h-9 w-36 shrink-0 sm:w-44">
                  <option value="">Stays</option>
                  {others.map(t => <option key={t.id} value={t.id}>To {t.abbr || t.name}</option>)}
                </BareSelect>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TeamSide({ team, assets, others, two }: { team: T; assets: Assets; others: T[]; two: boolean }) {
  const section = (title: string, kind: 'player' | 'pick' | 'list', rows: { id: number; label: string; sub?: string | null }[], none: string) => (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
      {rows.length ? <AssetRows from={team} kind={kind} rows={rows} others={others} two={two} /> : <p className="text-sm text-slate-500">{none}</p>}
    </div>
  );
  return (
    <Card className="min-w-0">
      <CardHeader title={(
        <span className="flex items-center gap-2.5">
          <TeamLogo team={team} size={28} />
          <span className="min-w-0 truncate">The {team.city} {team.name} give</span>
        </span>
      )} />
      <CardBody className="grid gap-4">
        {section('Players', 'player', assets.players.map(p => ({ id: p.id, label: p.label, sub: [p.number ? `#${p.number}` : null, p.status === 'ap' ? 'AP' : p.status !== 'active' ? p.status : null].filter(Boolean).join(' · ') || null })), 'No player on this season’s roster.')}
        {section('Draft picks', 'pick', assets.picks, 'No draft pick to trade.')}
        {section('Rights on a list', 'list', assets.entries, 'No list rights to trade.')}
        <div>
          <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Anything else</h3>
          <div className="flex flex-wrap gap-2">
            <BareInput name={`other:${team.id}`} label={`Anything else the ${team.name} give`} placeholder="Future considerations, cash…" maxLength={300} className="min-w-0 flex-1 basis-56" />
            {!two && (
              <BareSelect name={`otherTo:${team.id}`} label="Who gets it" className="w-36 shrink-0 sm:w-44">
                {others.map(t => <option key={t.id} value={t.id}>To {t.abbr || t.name}</option>)}
              </BareSelect>
            )}
          </div>
        </div>
      </CardBody>
    </Card>
  );
}

export default async function NewTradePage({ params, searchParams }: PageProps<'/office/[league]/movement/trades/new'>) {
  const o = await teamsOffice((await params).league);
  const sp = await searchParams;
  const all = await leagueTeams(o.league.id);
  const asked = (Array.isArray(sp.team) ? sp.team : sp.team ? [sp.team] : []).map(idOf).filter((x): x is number => !!x && all.has(x));
  // a team manager's own team is always in their trade
  const chosen = [...new Set(o.isAdmin || asked.some(t => o.teamIds.includes(t)) ? asked : [...o.teamIds.slice(0, 1), ...asked])];
  const mine = chosen.filter(t => o.teamIds.includes(t));
  const ok = chosen.length >= 2 && chosen.length <= 4 && (o.isAdmin || mine.length > 0);
  const seasonId = await currentSeasonId(o.league.id);
  const chosenTeams = chosen.map(id => all.get(id)!) as T[];
  const assets = ok ? await teamAssets(o.league.id, seasonId, chosen, id => { const t = all.get(id); return t ? t.abbr || t.name : '?'; }) : null;
  const base = `${o.base}/movement`;
  const listed = [...all.values()].filter(t => t.active || chosen.includes(t.id));

  return (
    <>
      <PageHeader
        title={o.isAdmin ? 'New trade' : 'Propose a trade'}
        crumbs={[{ href: base, label: 'Trades, waivers & lists' }, { href: `${base}/trades`, label: 'Trades' }, { label: o.isAdmin ? 'New trade' : 'Propose a trade' }]}
        subtitle={o.isAdmin
          ? 'Pick the teams, then what each one gives. Approving it moves the players to their new rosters, with their list rights and the rest of any suspension.'
          : 'Pick the team you’re trading with, then what each team gives. The other team accepts or turns it down, then the league approves it.'}
      />
      <Card className="mb-6">
        <CardHeader title="1. The teams" subtitle={o.isAdmin ? 'Two to four teams.' : 'Your team and one to three others.'} />
        <CardBody>
          <form method="get" className="flex flex-wrap items-center gap-2">
            {listed.map(t => (
              <label key={t.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-800 has-[:checked]:border-brand has-[:checked]:bg-brand/5">
                <input type="checkbox" name="team" value={t.id} defaultChecked={chosen.includes(t.id)} className="size-4 accent-[var(--brand)]" />
                <TeamLogo team={t} size={22} />
                {t.city} {t.name}
              </label>
            ))}
            <Button type="submit" variant="secondary" icon={<Check className="size-4" />} className="ml-auto">{ok ? 'Change the teams' : 'Choose these teams'}</Button>
          </form>
          {chosen.length === 1 && <Notice tone="warning" className="mt-3">A trade needs at least two teams.</Notice>}
          {chosen.length > 4 && <Notice tone="warning" className="mt-3">A trade can have four teams at most.</Notice>}
          {!o.isAdmin && chosen.length >= 2 && !mine.length && <Notice tone="warning" className="mt-3">Tick your own team too.</Notice>}
        </CardBody>
      </Card>

      {ok && assets && (
        <StateForm action={createTrade.bind(null, o.league.slug)} className="grid gap-6">
          <input type="hidden" name="teams" value={chosen.join(',')} />
          {!seasonId && <Notice tone="warning">There is no current season, so only picks, list rights and other items can be traded.</Notice>}
          <div>
            <h2 className="mb-3 flex items-center gap-2 font-display text-xl font-extrabold uppercase tracking-wide text-slate-900">
              <ArrowLeftRight className="size-5 text-slate-400" aria-hidden /> 2. What each team gives
            </h2>
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {chosenTeams.map(t => (
                <TeamSide key={t.id} team={t} assets={assets.get(t.id)!} others={chosenTeams.filter(x => x.id !== t.id)} two={chosen.length === 2} />
              ))}
            </div>
          </div>
          {o.isAdmin ? (
            <Card>
              <CardHeader title="3. Approve it or send it" />
              <CardBody className="grid gap-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <SelectField name="mode" label="The trade" value="approve" options={[
                    { value: 'approve', label: 'The teams agreed: approve it now' },
                    { value: 'send', label: 'Send it to the teams to answer' },
                  ]} />
                  <TextField name="effectiveDate" type="date" label="Effective" value={todayIn(o.league.timezone)} hint="The day the players join their new teams (approving now)." />
                </div>
                <TextAreaField name="notes" label="Notes" rows={3} maxLength={2000} hint="For the league’s file: conditions, who negotiated it…" />
                <FormFooter className="mt-0">
                  <SubmitButton pendingText="Saving…">Save the trade</SubmitButton>
                </FormFooter>
              </CardBody>
            </Card>
          ) : (
            <Card>
              <CardHeader title="3. Send it" subtitle="Your team accepts it as you send it. The other teams answer, then the league decides." />
              <CardBody className="grid gap-4">
                {mine.length > 1
                  ? <SelectField name="byTeam" label="Proposed by" value={mine[0]} options={mine.map(t => ({ value: t, label: `${all.get(t)!.city} ${all.get(t)!.name}` }))} />
                  : <input type="hidden" name="byTeam" value={mine[0]} />}
                <TextAreaField name="notes" label="Notes" rows={3} maxLength={2000} hint="For the other teams and the league: conditions, anything agreed by phone…" />
                <FormFooter className="mt-0">
                  <SubmitButton pendingText="Sending…">Send the trade</SubmitButton>
                </FormFooter>
              </CardBody>
            </Card>
          )}
        </StateForm>
      )}
    </>
  );
}
