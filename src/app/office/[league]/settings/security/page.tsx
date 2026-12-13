// Settings → Sign-in & data: whether the league's admins, or its whole staff, must use two-step
// sign-in (with who doesn't yet), and a download of everything the league keeps on the platform.
import type { Metadata } from 'next';
import { asc, eq } from 'drizzle-orm';
import { Download, ShieldCheck } from 'lucide-react';
import { FormFooter, SelectField, StateForm } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { leagueMembers, users } from '@/db/schema';
import { LEAGUE_TWO_STEP, leagueTwoStep, ruleCovers } from '@/lib/accounts/twostep-rule';
import { adminOffice } from '@/lib/people/context';
import { settingsTabs } from '../tabs';
import { saveTwoStepRule } from './actions';

export const metadata: Metadata = { title: 'Sign-in & data' };

const ROLE: Record<string, string> = { admin: 'League admin', editor: 'News editor', scorekeeper: 'Scorekeeper', team: 'Team manager' };

export default async function SecuritySettingsPage({ params }: PageProps<'/office/[league]/settings/security'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const rule = leagueTwoStep(league.settings);
  const rows = await db.select({ id: users.id, name: users.name, email: users.email, role: leagueMembers.role, on: users.totpEnabledAt })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(eq(leagueMembers.leagueId, league.id)).orderBy(asc(users.name), asc(users.email));
  const people = new Map<number, { id: number; name: string; roles: string[]; on: boolean }>();
  for (const r of rows) {
    const p = people.get(r.id) ?? people.set(r.id, { id: r.id, name: r.name || r.email, roles: [], on: !!r.on }).get(r.id)!;
    if (!p.roles.includes(r.role)) p.roles.push(r.role);
  }
  const staff = [...people.values()];
  const without = staff.filter(p => !p.on);

  return (
    <>
      <PageHeader title="League settings" subtitle="How the league appears on its website, in the platform's league directory and in emails." />
      <SectionTabs tabs={settingsTabs(o.base)} active="security" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader title="Two-step sign-in" subtitle="A code from a phone app on top of the password: a stolen or guessed password isn’t enough to get into the office." />
          <CardBody className="space-y-5">
            <StateForm action={saveTwoStepRule.bind(null, league.slug)}>
              <SelectField name="twoStep" label="Who must use it" value={rule ?? 'off'}
                hint="Someone the rule covers who hasn’t set it up is asked to, before the office opens for them (it takes about two minutes). If that’s you, you’ll be asked right away.">
                {(['off', 'admin', 'all'] as const).map(k => <option key={k} value={k}>{LEAGUE_TWO_STEP[k]}</option>)}
              </SelectField>
              <FormFooter><SubmitButton size="sm" icon={<ShieldCheck className="size-4" aria-hidden />}>Save</SubmitButton></FormFooter>
            </StateForm>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Staff without two-step sign-in {staff.length > 0 && <span className="font-normal text-slate-500">({without.length} of {staff.length})</span>}</h3>
              {without.length ? (
                <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {without.map(p => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                      <span className="font-medium text-slate-900">{p.name}</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {p.roles.map(r => <span key={r} className="text-xs text-slate-500">{ROLE[r] ?? r}</span>)}
                        {ruleCovers(rule, p.roles) && <Badge tone="amber">Asked to set it up</Badge>}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-1 text-sm text-slate-600">{staff.length ? 'Everyone on the staff uses it.' : 'Nobody on the staff yet.'}</p>}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Download the league’s data" subtitle="A copy of everything the league keeps here, to keep or move." />
          <CardBody className="space-y-4 text-sm text-slate-600">
            <p>
              A zip file with a spreadsheet (CSV) for each kind of record: seasons, teams, players, rosters, games and their events, discipline,
              lists and trades, awards, news, sponsors and more, with the league’s settings. Fans’ purchases and the change history stay here.
            </p>
            <a href={`${o.base}/settings/export`} download className={buttonClass('secondary', 'md', 'w-full justify-center')}>
              <Download className="size-4" aria-hidden /> Download a copy
            </a>
            <p className="text-xs text-slate-500">Made fresh each time; a big league can take a minute.</p>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
