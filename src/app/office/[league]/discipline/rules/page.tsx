import type { Metadata } from 'next';
import Link from 'next/link';
import { Pencil, Power, PowerOff, Trash2, Zap } from 'lucide-react';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { penaltyRules } from '@/lib/hockey/penalties';
import { leagueRules } from '@/lib/people/auto-suspensions';
import { adminOffice } from '@/lib/people/context';
import { pendingSuspensionCount } from '@/lib/people/discipline';
import { ruleCountsSomething, ruleSentence } from '@/lib/people/suspension-rules';
import { disciplineTabs } from '../tabs';
import { deleteRule, saveRule, setRuleActive } from './actions';
import { NEW_RULE, RuleForm } from './RuleForm';

export const metadata: Metadata = { title: 'Automatic suspensions' };

export default async function SuspensionRulesPage({ params }: PageProps<'/office/[league]/discipline/rules'>) {
  const o = await adminOffice((await params).league);
  const [rules, pen, pending] = await Promise.all([leagueRules(o.league.id), penaltyRules(o.league.id), pendingSuspensionCount(o.league.id)]);
  const className = (id: number | null) => (id ? pen.classById.get(id)?.name ?? null : null);
  const classes = pen.classes.filter(c => c.active || rules.some(r => r.penaltyClassId === c.id)).map(c => ({ id: c.id, name: c.name }));
  const infractions = pen.types.filter(t => t.active).map(t => t.name);
  const known = new Set(pen.types.map(t => t.name.toLowerCase()));
  const slug = o.league.slug;

  return (
    <>
      <PageHeader
        title="Discipline"
        subtitle="Rules that suspend a player once they reach a number of penalties in a season."
      />
      <SectionTabs tabs={disciplineTabs(o.base, { pending })} active="rules" />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader
              title="Rules"
              subtitle="When a game is made final, each player’s matching penalties of the season are counted, every game type included. The rule giving the most games applies."
            />
            {rules.length === 0 ? (
              <Empty className="m-4 py-10 sm:m-5" icon={<Zap />} title="No rules yet">
                Add one to suspend players automatically, such as for a third fighting major in a season.
              </Empty>
            ) : (
              <ul className="divide-y divide-slate-100">
                {rules.map(r => {
                  const cls = className(r.penaltyClassId);
                  const lostInfraction = !!r.infraction && !known.has(r.infraction.toLowerCase());
                  return (
                    <li key={r.id} className="px-4 py-4 sm:px-5">
                      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">
                            {r.name}
                            {!r.active && <Badge>Off</Badge>}
                            {r.review ? <Badge tone="purple">Waits for the office</Badge> : <Badge tone="blue">Starts right away</Badge>}
                            {lostInfraction && <Badge tone="amber">Infraction not in the league’s list</Badge>}
                            {!ruleCountsSomething(r) && <Badge tone="amber">Counts nothing</Badge>}
                          </p>
                          <p className={r.active ? 'mt-0.5 text-sm text-slate-700' : 'mt-0.5 text-sm text-slate-500'}>{ruleSentence(r, cls)}.</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1">
                          <form action={setRuleActive.bind(null, slug, r.id, !r.active)}>
                            <SubmitButton variant="ghost" size="xs" icon={r.active ? <PowerOff className="size-3.5" aria-hidden /> : <Power className="size-3.5" aria-hidden />}>
                              {r.active ? 'Turn off' : 'Turn on'}
                            </SubmitButton>
                          </form>
                          <form action={deleteRule.bind(null, slug, r.id)}>
                            <SubmitButton variant="ghost" size="xs" icon={<Trash2 className="size-3.5" aria-hidden />}
                              confirm={`Delete the rule “${r.name}”? Suspensions it made stay.`}>Delete</SubmitButton>
                          </form>
                        </div>
                      </div>
                      <details className="mt-2">
                        <summary className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900">
                          <Pencil className="size-3.5" aria-hidden /> Change
                        </summary>
                        <div className="mt-3 rounded-lg border border-slate-200 p-4">
                          <RuleForm
                            action={saveRule.bind(null, slug, r.id)}
                            values={{
                              name: r.name, penaltyClassId: r.penaltyClassId, infraction: r.infraction, count: r.count, kind: r.kind,
                              games: r.games, stepUp: r.stepUp, review: r.review, active: r.active,
                            }}
                            classes={classes}
                            infractions={infractions}
                            prefix={`rule${r.id}-`}
                            edit
                            submit="Save the rule"
                          />
                        </div>
                      </details>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader title="Add a rule" />
            <CardBody>
              <RuleForm
                action={saveRule.bind(null, slug, null)}
                values={NEW_RULE}
                classes={classes}
                infractions={infractions}
                prefix="new-rule-"
                submit="Add the rule"
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="How they work" />
            <CardBody className="space-y-2 text-sm text-slate-600">
              <p>A suspension starts the day after the game. The team’s managers hear about it, and game sheets and rosters show that the player can’t play.</p>
              <p>
                A rule that waits for the office puts the suspension on the{' '}
                <Link href={`${o.base}/discipline/suspensions`} className="font-medium text-brand hover:underline">suspensions list</Link>{' '}
                to confirm or dismiss. It isn’t shown on the site, and the player may play, until you confirm it.
              </p>
              <p>A new rule counts the season’s earlier penalties too, but it only suspends for games played from the day it is added.</p>
              <p>The penalty lengths and infractions come from <Link href={`${o.base}/rules/penalties`} className="font-medium text-brand hover:underline">Penalties</Link>.</p>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
