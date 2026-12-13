import type { Metadata } from 'next';
import { CheckField, FormFooter, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, formatTime, todayIn } from '@/lib/dates';
import { adminOffice } from '@/lib/people/context';
import { CLAIM_ORDERS, describeRule, type WaiverSettings } from '@/lib/people/waiver-rule';
import { leagueRule } from '@/lib/people/waivers';
import { saveWaiverRule } from '../../actions';

export const metadata: Metadata = { title: 'Waiver rule' };

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: h, label: formatTime(`${String(h).padStart(2, '0')}:00`) }));

export default async function WaiverRulePage({ params }: PageProps<'/office/[league]/movement/waivers/rule'>) {
  const o = await adminOffice((await params).league);
  const rule = await leagueRule(o.league);
  const saved = ((o.league.settings as { waivers?: WaiverSettings } | null)?.waivers) ?? {};
  const base = `${o.base}/movement`;
  const all = [...rule.holidays.entries()].sort(([a], [b]) => a.localeCompare(b));
  const today = todayIn(o.league.timezone);
  const upcoming = all.filter(([d]) => d >= today);

  return (
    <>
      <PageHeader
        title="Waiver rule"
        crumbs={[{ href: base, label: 'Trades, waivers & lists' }, { href: `${base}/waivers`, label: 'Waivers' }, { label: 'The rule' }]}
        subtitle="Which players released from a protected list go on waivers, how long claims stay open and who gets the first claim."
      />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="min-w-0">
          <CardBody>
            <StateForm action={saveWaiverRule.bind(null, o.league.slug)} className="grid gap-5">
              <CheckField name="on" label="Use waivers" checked={rule.on} hint="Off: a player released from a protected list is released at once." />
              <TextAreaField
                name="places" label="Players from" rows={4} value={(saved.places ?? []).join('\n')}
                hint="One place a line: a province or state (ON, Quebec), a country (Sweden) or a town (Smiths Falls, ON). Leave it empty for players from anywhere."
              />
              <div className="grid grid-cols-2 gap-4">
                <TextField name="ageMin" label="Youngest" type="number" min={10} max={30} value={rule.min} placeholder="Any age" />
                <TextField name="ageMax" label="Oldest" type="number" min={10} max={30} value={rule.max} placeholder="Any age" />
              </div>
              <SelectField name="ageOn" label="Age counted" value={rule.ageOn} options={[
                { value: 'season', label: `The age they turn in ${rule.year} (the year the season starts)` },
                { value: 'today', label: 'Their age today' },
              ]} />
              <div className="grid grid-cols-2 gap-4">
                <TextField name="days" label="Business days" type="number" min={1} max={15} value={rule.days} hint="Weekends and holidays don’t count." />
                <SelectField name="hour" label="Claims close at" value={rule.hour} options={HOURS} hint="On the last business day." />
              </div>
              <SelectField name="order" label="Claim order" value={rule.order} options={Object.entries(CLAIM_ORDERS).map(([value, label]) => ({ value, label }))} />
              <TextAreaField
                name="holidays" label="Holidays" rows={5} value={all.map(([d, n]) => `${d} ${n}`).join('\n')}
                hint="One a line: 2026-12-25 Christmas Day. Claims don’t close on a holiday."
              />
              <CheckField name="addHolidays" label="Add Canada’s holidays for this year and next" />
              <FormFooter className="mt-0">
                <SubmitButton pendingText="Saving…">Save the rule</SubmitButton>
              </FormFooter>
            </StateForm>
          </CardBody>
        </Card>
        <div className="grid min-w-0 grid-cols-1 content-start gap-6">
          <Card>
            <CardHeader title="The rule now" />
            <CardBody className="grid gap-3 text-sm text-slate-700">
              <p>{describeRule(rule)}</p>
              {rule.on && <p>{CLAIM_ORDERS[rule.order]}.</p>}
              {rule.on && rule.places.length > 0 && (
                <p className="text-slate-600">A player whose hometown or birth date isn’t on file goes on waivers too, so the league can look into it; it can still release them at once.</p>
              )}
            </CardBody>
          </Card>
          {upcoming.length > 0 && (
            <Card>
              <CardHeader title="Coming holidays" />
              <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                {upcoming.map(([d, n]) => (
                  <li key={d} className="flex justify-between gap-3 px-4 py-2 text-sm sm:px-5">
                    <span className="text-slate-800">{n}</span>
                    <span className="shrink-0 text-slate-500">{formatDay(d, 'medium')}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Notice tone="info">Players on waivers now keep the closing time they were given.</Notice>
        </div>
      </div>
    </>
  );
}
