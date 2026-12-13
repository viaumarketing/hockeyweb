import type { Metadata } from 'next';
import { Suspense } from 'react';
import { and, asc, eq } from 'drizzle-orm';
import { Globe, Star, Trash2 } from 'lucide-react';
import { CheckField, FormFooter, SelectField, StateForm, TextField } from '@/components/people/form';
import { SectionTabs } from '@/components/people/SectionTabs';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { leagueDomains, teams } from '@/db/schema';
import { leaguePlanState } from '@/lib/billing/standing';
import { env } from '@/lib/env';
import { adminOffice } from '@/lib/people/context';
import { checkDomain, platformTarget } from '@/lib/people/dns';
import { isApex } from '@/lib/people/domains';
import { addDomain, removeDomain, setPrimaryDomain } from '../actions';
import { settingsTabs } from '../tabs';

export const metadata: Metadata = { title: 'Domains' };

async function DnsCell({ domain }: { domain: string }) {
  const s = await checkDomain(domain);
  const tone = s.state === 'ok' ? 'green' : s.state === 'elsewhere' ? 'amber' : s.state === 'none' ? 'red' : 'neutral';
  const label = { ok: 'Points here', elsewhere: 'Points elsewhere', none: 'No DNS records', unknown: 'Can\'t check' }[s.state];
  return (
    <div>
      <Badge tone={tone}>{label}</Badge>
      {s.records.length > 0 && <p className="mt-1 max-w-xs truncate text-xs text-slate-500" title={s.records.join('\n')}>{s.records.slice(0, 2).join(' · ')}</p>}
    </div>
  );
}

export default async function DomainsPage({ params }: PageProps<'/office/[league]/settings/domains'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const [rows, teamRows, plan] = await Promise.all([
    db.select().from(leagueDomains).where(eq(leagueDomains.leagueId, league.id)).orderBy(asc(leagueDomains.createdAt)),
    db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
      .where(and(eq(teams.leagueId, league.id), eq(teams.active, true))).orderBy(asc(teams.city), asc(teams.name)),
    leaguePlanState(league.id),
  ]);
  const teamName = new Map(teamRows.map(t => [t.id, `${t.city} ${t.name}`]));
  const target = platformTarget();
  const example = rows[0]?.domain || 'yourleague.ca';
  return (
    <>
      <PageHeader title="League settings" subtitle="How the league appears on its website, in the platform's league directory and in emails." />
      <SectionTabs tabs={settingsTabs(o.base)} active="domains" />
      <div className="space-y-6">
        <Card>
          <CardHeader
            title="The league's own domains"
            subtitle={<>The site always works at <span className="font-medium text-slate-700">{env.appUrl.replace(/^https?:\/\//, '')}/{league.slug}</span>{env.baseDomain ? <> and <span className="font-medium text-slate-700">{league.slug}.{env.baseDomain}</span></> : null}. A domain of the league&apos;s own can show it too, or show one team&apos;s website.</>}
          />
          {rows.length === 0 ? (
            <CardBody>
              <Empty icon={<Globe />} title="No domains yet">Add a domain the league owns, like www.yourleague.ca, to show the league&apos;s site there.</Empty>
            </CardBody>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr><th>Domain</th><th>Shows</th><th>DNS now</th><th className="text-right">Actions</th></tr>
                </thead>
                <tbody>
                  {rows.map(d => (
                    <tr key={d.domain}>
                      <td>
                        <a href={`https://${d.domain}`} target="_blank" rel="noopener noreferrer" className="link">{d.domain}</a>
                        {d.isPrimary && <Badge tone="brand" className="ml-2"><Star className="size-3" aria-hidden /> Main address</Badge>}
                      </td>
                      <td>{d.teamId ? `${teamName.get(d.teamId) ?? 'A team'}'s website` : 'The league site'}</td>
                      <td>
                        <Suspense fallback={<span className="text-xs text-slate-400">Checking…</span>}>
                          <DnsCell domain={d.domain} />
                        </Suspense>
                      </td>
                      <td className="text-right">
                        <div className="inline-flex gap-1.5">
                          {!d.isPrimary && !d.teamId && (
                            <form action={setPrimaryDomain.bind(null, league.slug, d.domain)}>
                              <SubmitButton variant="secondary" size="xs">Make main</SubmitButton>
                            </form>
                          )}
                          <form action={removeDomain.bind(null, league.slug, d.domain)}>
                            <SubmitButton variant="ghost" size="xs" icon={<Trash2 className="size-3.5" />} confirm={`Remove ${d.domain}? It will stop showing the league's site.`}>Remove</SubmitButton>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title="Add a domain" />
            <CardBody>
              {!plan.has('domains') ? (
                <div className="space-y-3 text-sm text-slate-600">
                  <p>Custom domains {plan.plan ? <>aren&apos;t part of the {plan.plan.name} plan</> : <>aren&apos;t part of this league&apos;s plan</>}. Domains already added keep working.</p>
                  <ButtonLink href={`/office/${league.slug}/billing`} variant="accent" size="sm">See the plans</ButtonLink>
                </div>
              ) : (
              <StateForm action={addDomain.bind(null, league.slug)} className="space-y-4">
                <TextField name="domain" label="Domain" placeholder="www.yourleague.ca" autoComplete="off" spellCheck={false} hint="With or without www: both work." />
                <SelectField name="team" label="It shows" value="">
                  <option value="">The league&apos;s site</option>
                  {teamRows.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}&apos;s website</option>)}
                </SelectField>
                <CheckField name="primary" label="Make it the league's main address" hint="Emails and shared links use the main address." />
                <FormFooter className="mt-2"><SubmitButton pendingText="Adding…">Add domain</SubmitButton></FormFooter>
              </StateForm>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Connecting a domain" subtitle="Three steps, usually done in an afternoon." />
            <CardBody>
              <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700">
                <li><span className="font-semibold">Add it here</span>, so the platform knows which league it belongs to.</li>
                <li>
                  <span className="font-semibold">Add it to the platform&apos;s Railway service</span> (Settings → Networking → Custom Domain).
                  Railway shows the DNS record to create and issues the HTTPS certificate. If someone else runs the platform, send them the domain.
                </li>
                <li>
                  <span className="font-semibold">Create the DNS record</span> where the domain is managed:
                  <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50">
                    <table className="w-full text-left font-mono text-xs">
                      <thead><tr className="text-slate-500"><th className="px-3 py-1.5 font-semibold">Type</th><th className="px-3 py-1.5 font-semibold">Name</th><th className="px-3 py-1.5 font-semibold">Points to</th></tr></thead>
                      <tbody>
                        <tr className="border-t border-slate-200"><td className="px-3 py-1.5">CNAME</td><td className="px-3 py-1.5">www</td><td className="px-3 py-1.5">{target ? `the target Railway gives (often ${target})` : 'the target Railway gives'}</td></tr>
                        <tr className="border-t border-slate-200"><td className="px-3 py-1.5">ALIAS</td><td className="px-3 py-1.5">@ ({example})</td><td className="px-3 py-1.5">the same target, or forward it to www</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-2 text-slate-500">
                    {isApex(example) ? 'A bare domain can\'t take a CNAME at most providers: use ALIAS, ANAME or “CNAME flattening”, or forward it to www.' : 'Changes can take up to a day to reach everyone.'}
                  </p>
                </li>
              </ol>
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
