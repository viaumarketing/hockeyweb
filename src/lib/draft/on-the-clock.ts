// "You're on the clock": when a live draft's clock starts on a team's pick (the draft starts, or the
// pick before is made or passed), the team's managers get an email with the pick, the time allowed
// and a link to the draft room, and a phone alert if they turned office alerts on for their phone.
// Once per pick: a restarted clock, a paused draft that resumes or a pick undone back onto the clock
// sends nothing more (alerts_sent, key draft:<draftId>:<overall>). office.ts queues the check after
// each change to a draft.
import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/db';
import { draftPicks, drafts, teams } from '@/db/schema';
import { formatTime, localParts } from '@/lib/dates';
import { env } from '@/lib/env';
import { defineJob, enqueue } from '@/lib/jobs';
import { getLeagueById } from '@/lib/leagues';
import { leagueStaff, managersOf, toStaff } from '@/lib/people/staff-alerts';
import { ordinal, teamName } from '@/lib/text';
import { nextPick } from './logic';

const JOB = 'draft.on-the-clock';

/** The time a team has to pick, in words: 120 → '2 minutes', 90 → '1 minute 30 seconds'. */
export function allowedText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const part = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
  return [part(h, 'hour'), part(m, 'minute'), part(r, 'second')].filter(Boolean).join(' ') || '0 seconds';
}

export const draftRoomUrl = (slug: string, draftId: number) => `${env.appUrl}/office/${slug}/drafts/${draftId}/room`;

/** Tell the managers of the team on the clock, if they haven't been told about this pick. Answers whether it sent. */
export async function sendOnTheClock(draftId: number): Promise<boolean> {
  const [d] = await db.select().from(drafts).where(eq(drafts.id, draftId)).limit(1);
  if (!d || d.status !== 'live') return false;
  const picks = await db.select({
    id: draftPicks.id, round: draftPicks.round, pick: draftPicks.pick, overall: draftPicks.overall, teamId: draftPicks.teamId,
    playerName: draftPicks.playerName, playerId: draftPicks.playerId, skipped: draftPicks.skipped,
  }).from(draftPicks).where(eq(draftPicks.draftId, d.id));
  const cur = nextPick(picks);
  if (!cur) return false;
  const league = await getLeagueById(d.leagueId);
  if (!league || league.status !== 'active') return false;
  const managers = managersOf(await leagueStaff(league.id), [cur.teamId]);
  if (!managers.length) return false;
  const [team] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(and(eq(teams.id, cur.teamId), eq(teams.leagueId, league.id))).limit(1);
  const who = team ? teamName(team) : 'Your team';

  const deadline = d.pickSeconds && d.clockStartedAt ? new Date(d.clockStartedAt.getTime() + d.pickSeconds * 1000) : null;
  const pickLine = `Round ${cur.round}, pick ${cur.pick}: the ${ordinal(cur.overall)} pick overall in the ${d.name}.`;
  const timeLine = d.pickSeconds
    ? `You have ${allowedText(d.pickSeconds)} to make it${deadline ? `, until ${formatTime(localParts(deadline, league.timezone).time)} league time` : ''}.`
    : 'There’s no time limit on this pick.';
  return toStaff(managers, {
    key: `draft:${d.id}:${cur.overall}`,
    kind: 'office-draft',
    leagueId: league.id,
    subject: `You’re on the clock: pick ${cur.overall} in the ${d.name}`,
    heading: `${who} is on the clock`,
    lines: [pickLine, timeLine, 'Make the pick in the draft room.'],
    button: { label: 'Open the draft room', url: draftRoomUrl(league.slug, d.id) },
    push: { title: `On the clock: pick ${cur.overall}`, body: `${d.name}: ${d.pickSeconds ? `${allowedText(d.pickSeconds)} to pick` : 'your pick is up'}` },
  });
}

defineJob<{ draftId: number }>({
  name: JOB,
  retryLimit: 2,
  retryDelaySec: 20,
  async run({ draftId }) {
    await sendOnTheClock(draftId);
  },
});

/** After a change to a draft: the team now on the clock hears about it (a job, so the change never waits on email). */
export async function queueOnTheClock(draftId: number): Promise<void> {
  try {
    await enqueue(JOB, { draftId }, { singletonKey: `on-the-clock:${draftId}` });
  } catch (err) {
    console.warn(`[draft] couldn’t queue the on-the-clock alert for draft ${draftId}:`, (err as Error).message);
  }
}
