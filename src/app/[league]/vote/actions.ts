'use server';
// Fans voting on the league site: the player of the game (a game page) and a ballot
// (/<league>/vote/<slug>). A fan needs an account with a confirmed email address; attempts are
// limited per account (rate_limits), and each vote is checked against what's on offer right now.
import { refresh } from 'next/cache';
import { isLeagueStaff } from '@/lib/auth/permissions';
import { allow } from '@/lib/auth/rate-limit';
import { getViewer, type Viewer } from '@/lib/auth/viewer';
import type { FormState } from '@/lib/forms';
import { gameDetail } from '@/lib/hockey/queries';
import { getLeagueBySlug, type League } from '@/lib/leagues';
import { idOf } from '@/lib/people/context';
import { ballotChoices, ballotState, castBallotVote, checkPicks, getBallot, nextVoteAt } from '@/lib/site/ballots';
import { castGameVote, fanVoteSettings, fanVoteState, voteChoices } from '@/lib/site/fan-vote';
import { formatStamp } from '@/lib/dates';

/** Votes a fan may send in an hour: plenty for anyone voting by hand. */
const GAME_VOTES_AN_HOUR = 60;
const BALLOTS_AN_HOUR = 30;

type Fan = { league: League; viewer: Viewer } | { error: string };

async function fanOf(slug: string): Promise<Fan> {
  const league = await getLeagueBySlug(String(slug ?? ''));
  const viewer = await getViewer();
  if (!league || (league.status === 'hidden' && !isLeagueStaff(viewer, league.id))) return { error: 'That league isn’t on the site anymore.' };
  if (!viewer) return { error: 'Sign in to vote.' };
  if (!viewer.emailVerified) return { error: 'Confirm your email address to vote: open the link we sent you, or send a new one from your account page.' };
  return { league, viewer };
}

/** A fan's vote for the player of a game. */
export async function voteForPlayer(slug: string, gameId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const f = await fanOf(slug);
  if ('error' in f) return { ok: false, error: f.error };
  const { league, viewer } = f;
  const s = fanVoteSettings(league);
  const gid = idOf(gameId);
  const d = gid && s.on ? await gameDetail(league, gid) : null;
  if (!d) return { ok: false, error: 'Fans can’t vote in this game.' };
  const state = fanVoteState(d.game, league.timezone, s.hours);
  if (state !== 'open') return { ok: false, error: state === 'before' ? 'Voting opens when the game starts.' : 'Voting for this game is closed.' };
  const pid = idOf(fd.get('playerId'));
  if (!pid) return { ok: false, error: 'Pick a player, then send your vote.' };
  if (!(await allow(`vote:game:${viewer.id}`, GAME_VOTES_AN_HOUR, 3600))) return { ok: false, error: 'You’ve sent a lot of votes in the last hour. Try again later.' };
  const choice = (await voteChoices(league, d)).flatMap(t => t.players).find(p => p.playerId === pid);
  if (!choice) return { ok: false, error: 'That player didn’t dress for this game. Pick another.' };
  if (!(await castGameVote(league.id, d.game.id, viewer.id, pid))) return { ok: false, error: 'You voted in this game already.' };
  refresh();
  return { ok: true, message: `You voted for ${choice.name}.` };
}

/** A fan's ballot: the right number of players in each group, once (or once a day). */
export async function castBallot(slug: string, ballotId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const f = await fanOf(slug);
  if ('error' in f) return { ok: false, error: f.error };
  const { league, viewer } = f;
  const id = idOf(ballotId);
  const b = id ? await getBallot(league.id, id) : null;
  if (!b) return { ok: false, error: 'That ballot isn’t on the site anymore.' };
  const state = ballotState(b);
  if (state !== 'open') {
    return { ok: false, error: state === 'scheduled' ? `Voting opens ${formatStamp(b.opensAt, league.timezone)}.` : state === 'closed' ? 'Voting on this ballot is closed.' : 'That ballot isn’t open for voting.' };
  }
  if (!(await allow(`vote:ballot:${viewer.id}`, BALLOTS_AN_HOUR, 3600))) return { ok: false, error: 'You’ve tried to vote a lot in the last hour. Try again later.' };
  const choices = await ballotChoices(league, b);
  const offered = new Map([...choices].map(([g, list]) => [g, new Set(list.map(c => c.playerId))]));
  const raw: Record<string, number[]> = {};
  for (const g of b.groups) raw[g.id] = fd.getAll(`pick_${g.id}`).map(v => idOf(v)).filter((n): n is number => n != null);
  const checked = checkPicks(b.groups, offered, raw);
  if ('error' in checked) return { ok: false, error: checked.error };
  const saved = await castBallotVote(b, viewer.id, checked.picks, league.timezone);
  if (!saved.ok) return { ok: false, error: saved.error };
  refresh();
  const next = nextVoteAt(b, league.timezone);
  return { ok: true, message: next ? `Thanks for voting. You can vote again from ${formatStamp(next, league.timezone)}.` : 'Thanks for voting.' };
}
