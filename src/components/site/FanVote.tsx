// The fans' player of the game card on a game page (settings.fanVote): signed-in fans vote for one
// player who dressed while the vote is open; once they voted, or once it closes, the results show
// with their shares, and after it closes the fans' player of the game. On a league's own domain the
// platform's sign-in doesn't reach, so it links to the game on the platform's address.
import Link from 'next/link';
import { headers } from 'next/headers';
import { Trophy } from 'lucide-react';
import { voteForPlayer } from '@/app/[league]/vote/actions';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { getViewer } from '@/lib/auth/viewer';
import { env } from '@/lib/env';
import type { GameDetail } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import type { Site } from '@/lib/leagues';
import { gameFanVote, myGameVote, voteChoices, voteShareText, type FanVoteResult } from '@/lib/site/fan-vote';
import { pctIn, richText, stampText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import { FanVoteForm } from './FanVoteForm';

const SHOWN = 8;

/** The results as thin bars, the share and votes as text beside each name. */
export async function FanVoteResults({ results, total, mine, playerHref, t: given }: { results: FanVoteResult[]; total: number; mine?: number | null; playerHref: (id: number) => string; t?: Translator }) {
  const t = await siteText(given);
  const shown = results.slice(0, SHOWN);
  return (
    <div className="px-5 py-4">
      <ol className="space-y-3">
        {shown.map(r => (
          <li key={r.playerId}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">
                <Link href={playerHref(r.playerId)} className="font-medium text-slate-900 hover:underline">{r.name}</Link>
                {r.team && <span className="text-slate-500"> · {r.team.abbr || r.team.name}</span>}
                {mine === r.playerId && <span className="text-slate-500"> · {t('your vote')}</span>}
              </span>
              <span className="shrink-0 tabular-nums text-slate-700">
                <span className="font-semibold text-slate-900">{pctIn(t, voteShareText(r.share))}</span>
                <span className="text-slate-500"> · {t.n(r.votes, '{n} vote', '{n} votes')}</span>
              </span>
            </div>
            <div aria-hidden className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-brand" style={{ width: `${total ? Math.max(2, r.share * 100) : 0}%` }} />
            </div>
          </li>
        ))}
      </ol>
      {results.length > SHOWN && <p className="mt-3 text-xs text-slate-500">{t.n(results.length - SHOWN, 'And {n} other player with fewer votes.', 'And {n} other players with fewer votes.')}</p>}
      <p className="mt-3 text-xs text-slate-500">{t.n(total, '{n} fan voted.', '{n} fans voted.')}</p>
    </div>
  );
}

export async function FanVote({ site, d, playerHref }: { site: Site; d: GameDetail; playerHref: (id: number) => string }) {
  const { league } = site;
  const v = await gameFanVote(league, d);
  if (!v) return null;
  const tz = league.timezone;
  const t = await siteT(league);
  const title = <span className="flex items-center gap-2"><Trophy className="size-4 text-accent" aria-hidden />{t('Fans’ player of the game')}</span>;

  if (v.state === 'closed') {
    const w = v.winners;
    return (
      <Card>
        <CardHeader title={title} subtitle={t('Voting is closed')} />
        {w.length > 0 && (
          <div className="border-b border-slate-100 px-5 py-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{w.length > 1 ? t('Tied for the fans’ vote') : t('The fans chose')}</p>
            <ul className="mt-2 space-y-2">
              {w.map(r => (
                <li key={r.playerId} className="flex items-center gap-3">
                  <Avatar name={r.name} photoKey={r.photoKey} size={44} />
                  <div className="min-w-0">
                    <Link href={playerHref(r.playerId)} className="block truncate font-display text-lg font-bold leading-tight text-slate-900 hover:underline">{r.name}</Link>
                    <p className="flex items-center gap-1.5 text-xs text-slate-500">
                      {r.team && <TeamLogo team={r.team} size={14} />}
                      {r.team ? `${r.team.city} ${r.team.name}`.trim() : null}
                      <span className="tabular-nums">{r.team ? ' · ' : ''}{t('{share} of the vote', { share: pctIn(t, voteShareText(r.share)) })}</span>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        <FanVoteResults results={v.results} total={v.total} playerHref={playerHref} t={t} />
      </Card>
    );
  }

  const until = t('Vote until {when}', { when: stampText(t, v.closesAt, tz) });
  const intro = <p className="px-5 pt-4 text-sm text-slate-600">{t('Who was the best player in this game? Pick one player: you get one vote.')}</p>;
  const soFar = <p className="px-5 pb-4 pt-2 text-xs text-slate-500">{v.total ? `${t.n(v.total, '{n} fan voted so far.', '{n} fans voted so far.')} ` : ''}{t('The results show once you vote.')}</p>;

  // a league's own domain: sign-in lives on the platform's address
  if (site.mode === 'domain') {
    return (
      <Card>
        <CardHeader title={title} subtitle={until} />
        {intro}
        <div className="px-5 pt-3">
          <a href={`${env.appUrl}/${encodeURIComponent(league.slug)}/games/${d.game.id}`} className={buttonClass('primary', 'sm')}>{t('Vote on the league’s main site')}</a>
        </div>
        {soFar}
      </Card>
    );
  }
  const viewer = await getViewer();
  if (!viewer) {
    const path = (await headers()).get('x-hw-path') || '/';
    const back = site.mode === 'path' ? path : `/${league.slug}${path === '/' ? '' : path}`;
    return (
      <Card>
        <CardHeader title={title} subtitle={until} />
        {intro}
        <div className="px-5 pt-3">
          <a href={`/login?next=${encodeURIComponent(back)}`} className={buttonClass('primary', 'sm')}>{t('Sign in to vote')}</a>
        </div>
        {soFar}
      </Card>
    );
  }
  const mine = await myGameVote(d.game.id, viewer.id);
  if (mine) {
    const who = v.results.find(r => r.playerId === mine)?.name ?? t('your pick');
    return (
      <Card>
        <CardHeader title={title} subtitle={until} />
        <p className="px-5 pt-4 text-sm text-slate-700">
          {richText(t, 'Thanks for voting. You voted for {who}. The fans’ player of the game is named when voting closes.', { who: <span className="font-semibold text-slate-900">{who}</span> })}
        </p>
        <FanVoteResults results={v.results} total={v.total} mine={mine} playerHref={playerHref} t={t} />
      </Card>
    );
  }
  if (!viewer.emailVerified) {
    return (
      <Card>
        <CardHeader title={title} subtitle={until} />
        {intro}
        <p className="px-5 pb-4 pt-3 text-sm text-slate-700">
          {richText(t, 'Confirm your email address to vote: open the link we sent you when you signed up, or {link}.', {
            link: <a href={site.mode === 'path' ? '/account' : `${env.appUrl}/account`} className="link">{t('send a new one from your account')}</a>,
          })}
        </p>
      </Card>
    );
  }
  const teams = await voteChoices(league, d);
  if (!teams.some(x => x.players.length)) return null;
  return (
    <Card>
      <CardHeader title={title} subtitle={until} />
      {intro}
      <FanVoteForm action={voteForPlayer.bind(null, league.slug, d.game.id)} teams={teams} />
    </Card>
  );
}
