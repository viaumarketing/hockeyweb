// Voting's words on the league's website, in the site's language: when a ballot opens or closes,
// and the pick checks src/lib/site/ballots.ts writes (in English, for the office too). English gives
// exactly what the library gives.
import type { Translator } from '@/lib/i18n';
import { siteStamp } from '@/lib/i18n/format';
import { ballotState, ballotWhen } from '@/lib/site/ballots';

type Timing = Parameters<typeof ballotWhen>[0];

/** "Open until Fri, Dec 18, 2026, 11:59 PM" (ballotWhen), in the site's language. */
export function ballotWhenText(t: Translator, b: Timing, tz: string, now: number = Date.now()): string {
  if (t.locale === 'en') return ballotWhen(b, tz, now);
  const when = (at: Date | null) => siteStamp(t.locale, at, tz);
  const state = ballotState(b, now);
  if (state === 'draft') return t('Draft: only the office sees it');
  if (state === 'scheduled') return t('Opens {when}|ballot', { when: when(b.opensAt) });
  if (state === 'open') return b.closesAt ? t('Open until {when}', { when: when(b.closesAt) }) : t('Open|ballot');
  return b.closesAt && b.closesAt.getTime() <= now ? t('Closed {when}|ballot', { when: when(b.closesAt) }) : t('Closed|ballot');
}

/** 'vote once a day' or 'one vote each'. */
export const howOften = (t: Translator, daily: boolean) => (daily ? t('vote once a day') : t('one vote each'));

/** A message from voting (checkPicks, castBallotVote) in the site's language; a group keeps its name. */
export function voteMessage(t: Translator, msg: string): string {
  if (t.locale === 'en' || !msg) return msg;
  let m = /^(.+): pick from the players on the ballot\.$/.exec(msg);
  if (m) return t('{group}: pick from the players on the ballot.', { group: m[1] });
  m = /^(.+): pick (\d+) players?\. (?:You picked (\d+)\.|You haven’t picked anyone yet\.)$/.exec(msg);
  if (m) {
    const had = m[3] ? t('You picked {n}.', { n: m[3] }) : t('You haven’t picked anyone yet.');
    return `${t.n(Number(m[2]), '{group}: pick {n} player.', '{group}: pick {n} players.', { group: m[1] })} ${had}`;
  }
  return t(msg);
}
