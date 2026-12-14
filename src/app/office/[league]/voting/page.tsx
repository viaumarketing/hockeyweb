// Fan voting in the league office (admins and editors): the player-of-the-game vote on game pages,
// and the league's ballots (an all-star team, or anything else fans vote on).
import type { Metadata } from 'next';
import Link from 'next/link';
import { BarChart3, Plus, Vote } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Checkbox, Field, Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { contentOffice } from '@/lib/people/context';
import { ballotState, ballotWhen, leagueBallots, STATE_LABEL } from '@/lib/site/ballots';
import { DEFAULT_HOURS, fanVoteSettings, MAX_HOURS } from '@/lib/site/fan-vote';
import { plural } from '@/lib/text';
import { saveFanVoteSettings } from './actions';
import { STATE_TONE } from './labels';

export const metadata: Metadata = { title: 'Fan voting' };

export default async function VotingPage({ params }: PageProps<'/office/[league]/voting'>) {
  const o = await contentOffice((await params).league);
  const { league } = o;
  const list = await leagueBallots(league.id);
  const fv = fanVoteSettings(league);
  const now = Date.now();
  const base = `${o.base}/voting`;

  return (
    <>
      <PageHeader
        title="Fan voting"
        subtitle="Fans vote for the player of each game, and on ballots you make: an all-star team, or anything else. Fans need an account to vote."
        actions={<ButtonLink href={`${base}/new`} icon={<Plus className="size-4" aria-hidden />}>New ballot</ButtonLink>}
      />

      <Card className="mb-6">
        <CardHeader title="Fans’ player of the game" subtitle="On each game page, signed-in fans pick one player who dressed, from puck drop until the vote closes. Fans see the results once they vote, and everyone sees them when it closes." />
        <form action={saveFanVoteSettings.bind(null, league.slug)} className="flex flex-wrap items-end gap-x-6 gap-y-4 px-5 py-4">
          <Checkbox name="game" label="Fans vote for the player of the game" hint={fv.on ? 'On: the vote shows on game pages.' : 'Off: game pages show no vote.'} defaultChecked={fv.on} className="basis-72" />
          <Field label="Hours it stays open after a game" htmlFor="fv-hours" hint={`1 to ${MAX_HOURS} hours. A game is taken to end 3 hours after it starts.`} className="w-64">
            <Input id="fv-hours" name="hours" type="number" min={1} max={MAX_HOURS} defaultValue={fv.hours} placeholder={String(DEFAULT_HOURS)} />
          </Field>
          <SubmitButton size="md" variant="secondary">Save</SubmitButton>
        </form>
      </Card>

      <Card>
        <CardHeader title="Ballots" subtitle="Fans find the open ones under Vote in the league menu." />
        {list.length === 0 ? (
          <Empty className="m-5" icon={<Vote />} title="No ballots yet" action={<ButtonLink href={`${base}/new`} size="sm" icon={<Plus className="size-4" aria-hidden />}>Create a ballot</ButtonLink>}>
            Make an all-star ballot (3 forwards, 2 defence and a goalie), or any vote with groups of players.
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-left text-xs font-semibold text-slate-500">
                  <th scope="col" className="px-5 py-2">Ballot</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2">When</th>
                  <th scope="col" className="px-3 py-2 text-right">Ballots cast</th>
                  <th scope="col" className="px-5 py-2"><span className="sr-only">Results</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {list.map(b => {
                  const state = ballotState(b, now);
                  return (
                    <tr key={b.id}>
                      <td className="px-5 py-3">
                        <Link href={`${base}/${b.id}`} className="font-semibold text-slate-900 hover:text-brand hover:underline">{b.title}</Link>
                        <p className="text-xs text-slate-500">/vote/{b.slug} · {plural(b.groups.length, 'group')} · {b.daily ? 'once a day' : 'once'}</p>
                      </td>
                      <td className="px-3 py-3"><Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge></td>
                      <td className="px-3 py-3 text-slate-600">{state === 'draft' ? '–' : ballotWhen(b, league.timezone, now)}</td>
                      <td className="px-3 py-3 text-right tabular-nums text-slate-700">{b.cast}</td>
                      <td className="px-5 py-3 text-right">
                        <Link href={`${base}/${b.id}/results`} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                          <BarChart3 className="size-4" aria-hidden />Results
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
