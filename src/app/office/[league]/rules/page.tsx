import type { Metadata } from 'next';
import Link from 'next/link';
import { ListOrdered } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextField } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { TiebreakerOrder } from '@/components/people/TiebreakerOrder';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { leaguePlanState } from '@/lib/billing/standing';
import { env } from '@/lib/env';
import { standingsFor } from '@/lib/hockey/queries';
import { TIEBREAKER_BY_KEY, TIEBREAKERS, tiebreakerKeys, type H2HMap, type StandingsRow } from '@/lib/hockey/standings';
import { getCurrentSeason } from '@/lib/leagues';
import { adminOffice } from '@/lib/people/context';
import { explainRanking, pointsText } from '@/lib/people/rules';
import { saveRules } from './actions';
import { rulesTabs } from './tabs';

export const metadata: Metadata = { title: 'Rules & standings' };

// items whose value is "fewer is better": the standings compare them negated
const NEGATED = new Set(['gp', 'ga', 'l', 'pim']);

function shown(key: string, r: StandingsRow, ids: Set<number>, h: H2HMap): string {
  const tb = TIEBREAKER_BY_KEY.get(key);
  if (!tb) return '';
  if (tb.show) return tb.show(r);
  const v = tb.val(r, ids, h);
  return String(NEGATED.has(key) ? -v : v);
}

async function RankingToday({ o }: { o: Awaited<ReturnType<typeof adminOffice>> }) {
  const season = await getCurrentSeason(o.league.id);
  if (!season) return null;
  const st = await standingsFor(o.league, season.id);
  const played = st.rows.some(r => r.gp > 0);
  const keys = tiebreakerKeys(o.league.rules);
  const { order, decided } = explainRanking(st.rows, keys, st.h2h);
  return (
    <Card className="mt-8">
      <CardHeader
        title="How the standings rank today"
        subtitle={<>{season.name}, regular season, with the saved rules. Where teams were level, it shows what put one ahead of the next. <Link className="font-medium text-brand hover:underline" href={`/${o.league.slug}/standings`} target="_blank">Public standings</Link></>}
      />
      {!played ? (
        <CardBody>
          <Empty icon={<ListOrdered />} title="No final games yet">The ranking shows here once games of {season.name} are final.</Empty>
        </CardBody>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <thead className="border-y border-slate-100 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-10 px-4 py-2 text-right">#</th>
                <th className="px-2 py-2">Team</th>
                <th className="px-2 py-2 text-right">GP</th>
                <th className="px-2 py-2 text-right">PTS</th>
                <th className="px-4 py-2">Ahead of the next team on</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {order.map((r, i) => {
                const d = decided.get(r.team.id);
                const next = order[i + 1];
                const ids = new Set([r.team.id, next?.team.id ?? 0]);
                return (
                  <tr key={r.team.id}>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-500">{i + 1}</td>
                    <td className="px-2 py-2 font-medium text-slate-900">{`${r.team.city || ''} ${r.team.name}`.trim()}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.gp}</td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">{r.pts}</td>
                    <td className="px-4 py-2">
                      {!d || !next ? <span className="text-slate-400">—</span> : d.index === 0 ? (
                        <span className="text-slate-600">{d.label}</span>
                      ) : (
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <Badge tone={d.key ? 'amber' : 'red'}>{d.key ? `Tiebreaker ${d.index}` : 'Still level'}</Badge>
                          <span className="text-slate-700">
                            {d.label}
                            {d.key && !TIEBREAKER_BY_KEY.get(d.key)?.h2h && (
                              <span className="text-slate-500"> · {shown(d.key, r, ids, st.h2h)} to {shown(d.key, next, ids, st.h2h)} ({next.team.abbr || next.team.name})</span>
                            )}
                          </span>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export default async function RulesPage({ params }: PageProps<'/office/[league]/rules'>) {
  const o = await adminOffice((await params).league);
  const r = o.league.rules;
  const options = TIEBREAKERS.map(t => ({ key: t.key, label: t.label, col: t.col }));
  const plan = await leaguePlanState(o.league.id);
  const hasClaude = !!env.anthropicApiKey && plan.has('ai_recaps');
  const claudeHint = !env.anthropicApiKey
    ? 'Claude needs an Anthropic API key on the platform.'
    : !plan.has('ai_recaps') ? `Claude recaps ${plan.plan ? `aren't part of the ${plan.plan.name} plan` : "aren't part of this league's plan"}: the template writes them instead.` : undefined;
  return (
    <>
      <PageHeader title="Rules & standings" subtitle="The league's points system, game length and how its standings are ranked. Changes apply to every game already played." />
      <SectionTabs tabs={rulesTabs(o.base)} active="rules" />
      <StateForm action={saveRules.bind(null, o.league.slug)} className="space-y-6">
        <Card>
          <CardHeader title="Points" subtitle={<>The league plays a <span className="font-medium text-slate-700">{pointsText(r.points)}</span> system (win, overtime loss, shootout loss, tie).</>} />
          <CardBody className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <TextField name="win" label="Win" type="number" inputMode="numeric" min={0} max={10} value={r.points.win} />
            <TextField name="otl" label="Overtime loss" type="number" inputMode="numeric" min={0} max={10} value={r.points.otl} />
            <TextField name="sol" label="Shootout loss" type="number" inputMode="numeric" min={0} max={10} value={r.points.sol} />
            <TextField name="tie" label="Tie" type="number" inputMode="numeric" min={0} max={10} value={r.points.tie} hint="A game that ends level." />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Periods & overtime" subtitle="The scorekeeping console’s clock and the game summaries use these." />
          <CardBody className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <TextField name="periodCount" label="Periods" type="number" inputMode="numeric" min={1} max={4} value={r.periods.count} />
            <TextField name="periodMinutes" label="Period length" type="number" inputMode="numeric" min={1} max={30} value={r.periods.minutes} hint="Minutes" />
            <TextField name="otMinutes" label="Overtime" type="number" inputMode="numeric" min={0} max={30} value={r.periods.otMinutes} hint="Minutes; 0 for none" />
            <TextField name="playoffOtMinutes" label="Playoff overtime" type="number" inputMode="numeric" min={1} max={30} value={r.periods.playoffOtMinutes} hint="Minutes per period" />
            <CheckField name="shootout" label="Shootout when overtime ends level" hint="Regular season only; playoff games play overtime until a goal." checked={r.periods.shootout} className="col-span-2 sm:col-span-4" />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Standings order" subtitle="The first item ranks the standings; each next one only splits teams still level. Head-to-head items look only at games between the teams that are level." />
          <CardBody className="space-y-5">
            <TiebreakerOrder initial={tiebreakerKeys(r)} options={options} />
            <CheckField name="clinch" label="Show clinch marks" hint="x, y, z next to teams sure of a playoff spot or first place, e next to teams that can no longer make the playoffs." checked={r.clinch.show} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Discipline & rosters" />
          <CardBody className="grid gap-5 sm:grid-cols-2">
            <TextField name="reviewMinutes" label="Review a player at" type="number" inputMode="numeric" min={1} max={60} value={r.reviewMinutes}
              hint="Penalty minutes in one penalty that put it in the discipline review list, with every penalty whose length or infraction is marked for review." />
            <TextField name="apGameLimit" label="Games an affiliate (AP) player may play" type="number" inputMode="numeric" min={1} max={200} value={r.apGameLimit}
              placeholder="No limit" hint="Leave empty for no limit." />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Roster limits"
            subtitle="Players who count: active, injured and suspended (not AP call-ups, inactive or released players). Leave a box empty for no limit."
          />
          <CardBody className="grid grid-cols-2 gap-5 sm:grid-cols-4">
            <TextField name="maxPlayers" label="Players on a roster" type="number" inputMode="numeric" min={1} max={200} value={r.roster.maxPlayers} placeholder="No limit" />
            <TextField name="maxGoalies" label="Goalies on a roster" type="number" inputMode="numeric" min={1} max={50} value={r.roster.maxGoalies} placeholder="No limit" />
            <TextField name="maxOverage" label="Overage players" type="number" inputMode="numeric" min={0} max={200} value={r.roster.maxOverage} placeholder="No limit" />
            <TextField name="overageAge" label="Overage age" type="number" inputMode="numeric" min={5} max={99} value={r.roster.overageAge} placeholder="None"
              hint="A player who turns this age or older in the year the season starts." />
            <TextField name="maxImports" label="Import players" type="number" inputMode="numeric" min={0} max={200} value={r.roster.maxImports} placeholder="No limit"
              hint="Ticked on the player’s page." />
            <TextField name="maxDressedSkaters" label="Skaters dressed" type="number" inputMode="numeric" min={1} max={60} value={r.roster.maxDressedSkaters} placeholder="No limit"
              hint="For one game." />
            <TextField name="maxDressedGoalies" label="Goalies dressed" type="number" inputMode="numeric" min={1} max={10} value={r.roster.maxDressedGoalies} placeholder="No limit"
              hint="For one game." />
            <SelectField name="rosterEnforce" label="When a team goes over" value={r.roster.enforce} options={[
              { value: 'warn', label: 'Warn' },
              { value: 'block', label: 'Don’t allow it' },
            ]} hint="Trades are never stopped: they only warn." />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Games & recaps" />
          <CardBody className="grid gap-5 sm:grid-cols-3">
            <TextField name="defaultGameTime" label="Usual start time" type="time" value={r.defaultGameTime} hint="Filled in for new games." />
            <SelectField name="recapMode" label="When a game goes final" value={r.recaps.mode} options={[
              { value: 'draft', label: 'Write a recap as a draft' },
              { value: 'publish', label: 'Write and publish a recap' },
              { value: 'off', label: 'Don’t write recaps' },
            ]} hint="Drafts wait in News for an editor." />
            <SelectField name="recapWriter" label="Recaps written by" value={r.recaps.writer} options={[
              { value: 'template', label: 'The game summary template' },
              { value: 'claude', label: hasClaude ? 'Claude' : !env.anthropicApiKey ? 'Claude (not set up on this platform)' : 'Claude (not in this plan)' },
            ]} hint={claudeHint} />
          </CardBody>
        </Card>

        <FormFooter className="border-0 pt-0">
          <SubmitButton pendingText="Saving…">Save rules</SubmitButton>
        </FormFooter>
      </StateForm>

      <RankingToday o={o} />
    </>
  );
}
