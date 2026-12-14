import type { Metadata } from 'next';
import Link from 'next/link';
import { ClipboardList, Lock, Target } from 'lucide-react';
import { CheckField, FormFooter, StateForm } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { STAT_GROUPS, STATS, TRACKED_INPUT_LABELS, trackedInputs, type StatDef, type StatKind } from '@/lib/hockey/stat-catalog';
import { adminOffice } from '@/lib/people/context';
import { rulesTabs } from '../tabs';
import { resetPlayerStats, savePlayerStats, saveShotMap } from './actions';

export const metadata: Metadata = { title: 'Player stats' };

const field = (kind: StatKind, key: string) => `${kind === 'skater' ? 'sk' : 'gk'}_${key}`;

function Abbr({ children }: { children: string }) {
  return <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 align-[1px] text-[11px] font-semibold tabular-nums text-slate-600">{children}</span>;
}

function StatRow({ d, on }: { d: StatDef; on: boolean }) {
  if (d.core) {
    return (
      <div className="flex items-start gap-3 text-sm">
        <Lock className="mt-0.5 size-4 shrink-0 text-slate-400" aria-hidden />
        <span>
          <span className="font-medium text-slate-800">{d.title}<Abbr>{d.label}</Abbr></span>
          <span className="block text-slate-500">{d.about}</span>
        </span>
      </div>
    );
  }
  return <CheckField name={field(d.kind, d.key)} checked={on} label={<>{d.title}<Abbr>{d.label}</Abbr></>} hint={d.about} />;
}

function StatCard({ kind, title, shown }: { kind: StatKind; title: string; shown: string[] }) {
  const all = STATS[kind];
  return (
    <Card>
      <CardHeader title={title} subtitle={`${shown.length} of ${all.length} stats shown.`} />
      <CardBody className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
        {STAT_GROUPS[kind].map(g => {
          const defs = all.filter(d => d.group === g.key);
          if (!defs.length) return null;
          return (
            <fieldset key={g.key} className="min-w-0">
              <legend className="mb-1 text-sm font-semibold text-slate-900">{g.title}</legend>
              {g.key === 'tracked' && <p className="mb-3 text-xs text-slate-500">These show on the site once the scorekeeper has typed some in.</p>}
              {g.key === 'core' && <p className="mb-3 text-xs text-slate-500">Every league shows these.</p>}
              <div className="mt-3 space-y-3">
                {defs.map(d => <StatRow key={d.key} d={d} on={shown.includes(d.key)} />)}
              </div>
            </fieldset>
          );
        })}
      </CardBody>
    </Card>
  );
}

export default async function PlayerStatsPage({ params }: PageProps<'/office/[league]/rules/stats'>) {
  const o = await adminOffice((await params).league);
  const shown = o.league.rules.playerStats;
  const inputs = trackedInputs(shown.skater);
  const pm = shown.skater.includes('pm');
  const shotMap = o.league.settings?.shotMap === true;
  return (
    <>
      <PageHeader title="Rules & standings" subtitle="The league's points system, game length and how its standings are ranked. Changes apply to every game already played." />
      <SectionTabs tabs={rulesTabs(o.base)} active="stats" />
      <p className="mb-6 max-w-3xl text-sm text-slate-600">
        Choose the player stats your league keeps. A stat that is off doesn’t show on your website, in its API or embeds, and the scoring console
        stops asking for it. Turning one back on brings back everything already recorded. <Link className="font-medium text-brand hover:underline" href={`/${o.league.slug}/stats`} target="_blank">Public stats</Link>
      </p>
      <StateForm action={savePlayerStats.bind(null, o.league.slug)} className="space-y-6">
        <StatCard kind="skater" title="Skaters" shown={shown.skater} />
        <StatCard kind="goalie" title="Goalies" shown={shown.goalie} />
        <Card>
          <CardHeader title="What the scorekeeper records" subtitle="With the stats saved now. Save to update it." />
          <CardBody className="flex items-start gap-3 text-sm text-slate-700">
            <ClipboardList className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
            <div className="space-y-1.5">
              <p>
                {inputs.length
                  ? <>In the console’s <span className="font-medium">Players</span> tab, for each player: {inputs.map(i => TRACKED_INPUT_LABELS[i].title.toLowerCase()).join(', ')}.</>
                  : <>Nothing to type in for each player: the console’s Players tab stays hidden.</>}
              </p>
              <p>{pm ? 'For each goal, the players on the ice (for plus/minus).' : 'Not the players on the ice for goals: plus/minus is off.'}</p>
            </div>
          </CardBody>
        </Card>
        <FormFooter className="border-0 pt-0">
          <SubmitButton pendingText="Saving…">Save player stats</SubmitButton>
        </FormFooter>
      </StateForm>
      <StateForm action={resetPlayerStats.bind(null, o.league.slug)} fieldPrefix="reset-" className="mt-2 flex flex-wrap justify-end">
        <SubmitButton variant="ghost" size="sm" pendingText="Restoring…" confirm="Show the standard player stats again? Stats you turned on or off go back to how they were at the start.">
          Back to the standard stats
        </SubmitButton>
      </StateForm>
      <StateForm action={saveShotMap.bind(null, o.league.slug)} fieldPrefix="shots-" className="mt-6">
        <Card>
          <CardHeader title="Shot locations" subtitle={shotMap ? 'On: the scorekeeper records where shots come from.' : 'Off.'} />
          <CardBody className="flex items-start gap-3">
            <Target className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
            <div className="space-y-3">
              <CheckField name="shotMap" checked={shotMap} label="Record where shots come from"
                hint="The scoring console gets a Shot map: the scorekeeper taps where each shot was taken from, the shooter if known, and whether it was on goal, missed or blocked. A shot on goal counts in the team’s shots, so it isn’t entered twice. Goals can get their spot too. Your website draws shot charts from them." />
              <p className="text-xs text-slate-500">Turning it off hides the Shot map and keeps the spots already recorded.</p>
            </div>
          </CardBody>
        </Card>
        <FormFooter className="border-0 pt-0">
          <SubmitButton pendingText="Saving…">Save shot locations</SubmitButton>
        </FormFooter>
      </StateForm>
    </>
  );
}
