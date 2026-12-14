// The video for one game, shown in the game centre (inline) and on its watch page (theatre): the
// live stream or the replay, or what it takes to watch (sign in, a package, a game pass). Owned
// by the video module. Signed playback links are only made for someone who may watch. On the
// watch page a live stream carries the score bar (./score-bar), which viewers can switch off. In
// the league site's language.
import Link from 'next/link';
import { and, eq } from 'drizzle-orm';
import { CalendarClock, Clapperboard, ExternalLink, Film, Maximize2, Radio, Video } from 'lucide-react';
import { db } from '@/db';
import { games } from '@/db/schema';
import { getViewer } from '@/lib/auth/viewer';
import { cx } from '@/lib/cx';
import { todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { runtime } from '@/lib/hockey/format';
import { resolveSettings } from '@/lib/hockey/settings';
import { siteDay, siteTime } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href, type Site } from '@/lib/leagues';
import { cleanUrl } from '@/lib/text';
import { watchAccess } from '@/lib/video/access';
import { liveSource, replaySource } from '@/lib/video/playback';
import { withTeams } from '@/lib/video/queries';
import { videoStates } from '@/lib/video/state';
import { AccessPrompt } from './AccessPrompt';
import { promptFor } from './prompt';
import { VideoCover } from './VideoCover';
import { VideoPlayer, type PlayerPart } from './VideoPlayer';
import { VideoRefresh } from './VideoRefresh';
import { scoreBarState, stateAddress } from './score-bar/data';
import { ScoreBarOverlay, ScoreBarSwitch } from './score-bar/ScoreBarOverlay';

export async function GameVideo({ site, gameId, variant = 'inline', className, scoreBar = false }: {
  site: Site;
  gameId: number;
  variant?: 'inline' | 'theatre';
  className?: string;
  /** the score bar over a live stream (the watch page) */
  scoreBar?: boolean;
}) {
  const { league } = site;
  const [g] = await db.select().from(games).where(and(eq(games.id, gameId), eq(games.leagueId, league.id))).limit(1);
  if (!g) return null;
  const theatre = variant === 'theatre';
  const t = await siteT(league);
  const l = t.locale;
  const st = (await videoStates(league, [g])).get(g.id);
  const [game] = await withTeams(league.id, [g]);
  const title = t('{away} at {home}', { away: `${game.away.city} ${game.away.name}`.trim(), home: `${game.home.city} ${game.home.name}`.trim() });

  if (!st) {
    // streamed somewhere else (the team's own stream)
    const home = (await leagueTeams(league.id)).get(g.homeTeamId);
    const ext = cleanUrl(g.streamUrl) ?? cleanUrl(home?.streamUrl);
    if (!ext || ['final', 'cancelled', 'postponed'].includes(g.status)) return null;
    return (
      <section id="watch" aria-label={t('Game video')} className={cx('scroll-mt-24', className)}>
        <a href={ext} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 rounded-card bg-slate-900 px-4 py-3 text-white shadow-card hover:bg-slate-800">
          <Video className="size-5 shrink-0 text-white/70" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{t('Watch this game')}</span>
            <span className="block truncate text-sm text-white/65">{t('Streamed by the team on {site}', { site: new URL(ext).hostname.replace(/^www\./, '') })}</span>
          </span>
          <ExternalLink className="size-4 shrink-0 text-white/60" aria-hidden />
        </a>
      </section>
    );
  }

  const viewer = site.mode === 'domain' ? null : await getViewer();
  const kind = st.state === 'replay' || st.state === 'saving' ? 'replay' : 'live';
  const access = await watchAccess(viewer, league, g, kind);
  const rule = resolveSettings(league.settings).video.access;
  const pageOnPlatform = theatre ? `/${league.slug}/watch/${g.id}` : `/${league.slug}/games/${g.id}#watch`;
  const theatreHref = href(site, `/watch/${g.id}`);
  const drop = g.time ? siteTime(l, g.time) : '';
  const puckDrop = drop ? ` · ${t('puck drop {time}', { time: drop })}` : '';
  const freeGame = g.freeVideo && rule === 'package';

  // strips (inline): coming up, or the replay being saved
  if (!theatre && (st.state === 'upcoming' || st.state === 'saving')) {
    const prompt = !access.ok ? await promptFor({ site, access, kind, game: g, returnPath: pageOnPlatform, compact: true }) : null;
    const note = st.state === 'saving'
      ? t('It will play here shortly after the final horn.')
      : `${siteDay(l, g.date, 'long')}${puckDrop}${access.ok ? '' : ` · ${rule === 'account' || freeGame ? t('free with an account') : t('with a pass')}`}`;
    return (
      <section id="watch" aria-label={t('Game video')} className={cx('scroll-mt-24', className)}>
        <div className="flex flex-wrap items-center gap-3 rounded-card bg-slate-950 px-4 py-3 text-white shadow-card">
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-white/10" aria-hidden>
            {st.state === 'saving' ? <Clapperboard className="size-5" /> : <CalendarClock className="size-5" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{st.state === 'saving' ? t('The replay is being saved') : t('Streamed live on this page')}</span>
            <span className="block text-sm text-white/65">{note}</span>
          </span>
          {prompt && st.state === 'upcoming' && (
            <a
              href={prompt.platformHref ?? (prompt.access === 'package' && !prompt.freeGame ? prompt.packagesHref : prompt.loginHref)}
              className="inline-flex h-9 items-center rounded-lg bg-accent px-4 text-sm font-semibold text-accent-contrast hover:brightness-110"
            >
              {prompt.platformHref ? t('Watch on the platform') : prompt.access === 'package' && !prompt.freeGame ? t('Get a pass') : t('Sign in')}
            </a>
          )}
          <VideoRefresh gameIds={[g.id]} />
        </div>
      </section>
    );
  }

  // the player, or a cover saying what it takes
  let parts: PlayerPart[] = [];
  if (access.ok && (st.state === 'live' || st.state === 'pregame') && st.camera) {
    const s = await liveSource(st.camera, league.secondaryColor);
    if (s) parts = [{ key: `live:${st.camera.id}`, label: t('Live'), durationSec: null, ...s }];
  } else if (access.ok && st.state === 'replay') {
    for (const [i, v] of st.ready.entries()) {
      const s = await replaySource(v, league.secondaryColor);
      if (s) parts.push({ key: `video:${v.id}`, label: t('Part {n}', { n: i + 1 }), durationSec: v.durationSec, ...s });
    }
  }
  const sample = parts.length > 0 && (st.state === 'replay' ? st.ready[0]?.provider === 'demo' : st.camera?.provider === 'demo');
  const bar = scoreBar && parts[0]?.live ? await scoreBarState(league, g.id) : null;
  const prompt = !access.ok ? await promptFor({ site, access, kind, game: g, returnPath: pageOnPlatform, compact: !theatre }) : null;

  const label = st.state === 'replay'
    ? t('Replay')
    : st.state === 'pregame'
      ? `${t('Pre-game')}${puckDrop}`
      : st.state === 'waiting'
        ? t('Live · waiting for the camera')
        : st.state === 'upcoming'
          ? `${g.date === todayIn(league.timezone) ? t('Today') : siteDay(l, g.date, 'short')}${drop ? ` · ${drop}` : ''}`
          : st.state === 'saving' ? t('Replay coming') : t('Live');
  const total = st.ready.reduce((n, v) => n + (v.durationSec || 0), 0);

  return (
    <section id="watch" aria-label={t('Game video')} className={cx('scroll-mt-24', className)}>
      <div className={cx('overflow-hidden bg-slate-950 text-white', theatre ? 'sm:rounded-xl' : 'rounded-card shadow-card')}>
        {parts.length ? (
          <VideoPlayer
            parts={parts} title={title} theatre={theatre} track={{ gameId: g.id, kind: parts[0].live ? 'live' : 'replay' }}
            overlay={bar ? <ScoreBarOverlay initial={{ serverNow: Date.now(), game: bar }} stateUrl={stateAddress(league.slug, g.id)} /> : undefined}
          />
        ) : (
          // the player's size, or taller when what it says needs the room (a phone): the spacer and
          // the cover share one grid cell, as tall as the taller of the two
          <div className="grid grid-cols-1">
            <div aria-hidden className="col-start-1 row-start-1 aspect-video" />
            <VideoCover home={game.home} away={game.away} compact={!theatre} className="relative col-start-1 row-start-1 py-6">
              {prompt ? (
                <AccessPrompt {...prompt} t={t} />
              ) : st.state === 'waiting' ? (
                <div className="max-w-md px-5">
                  <p className={cx('font-display font-bold uppercase', theatre ? 'text-3xl' : 'text-xl')}>{t('Waiting for the video')}</p>
                  <p className="mt-1.5 text-sm text-white/75">
                    {st.camera?.name
                      ? t('The camera at {camera} isn’t sending video right now. It will play here as soon as it starts: no need to reload.', { camera: st.camera.name })
                      : t('The camera at the rink isn’t sending video right now. It will play here as soon as it starts: no need to reload.')}
                  </p>
                </div>
              ) : st.state === 'upcoming' ? (
                <div className="max-w-md px-5">
                  <p className={cx('font-display font-bold uppercase', theatre ? 'text-3xl' : 'text-xl')}>{t('Streamed live here')}</p>
                  <p className="mt-1.5 text-sm text-white/75">{siteDay(l, g.date, 'long')}{puckDrop}</p>
                </div>
              ) : st.state === 'saving' ? (
                <div className="max-w-md px-5">
                  <p className={cx('font-display font-bold uppercase', theatre ? 'text-3xl' : 'text-xl')}>{t('The replay is being saved')}</p>
                  <p className="mt-1.5 text-sm text-white/75">{t('It will play here shortly after the final horn: no need to reload.')}</p>
                </div>
              ) : (
                <div className="max-w-md px-5">
                  <p className={cx('font-display font-bold uppercase', theatre ? 'text-3xl' : 'text-xl')}>{t('The video can’t be played right now')}</p>
                  <p className="mt-1.5 text-sm text-white/75">{t('Try again in a few minutes.')}</p>
                </div>
              )}
            </VideoCover>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            {st.state === 'replay' ? <Film className="size-4 text-white/70" aria-hidden /> : <Radio className={cx('size-4', st.onAir ? 'text-live' : 'text-white/70')} aria-hidden />}
            {label}
          </span>
          {st.state === 'replay' && total > 0 && <span className="text-white/60">{runtime(total)}{st.ready.length > 1 ? ` · ${t.n(st.ready.length, '{n} part', '{n} parts')}` : ''}</span>}
          {freeGame && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-inset ring-emerald-400/30">{t('Free game')}</span>}
          {sample && <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs font-semibold text-white/70" title={t('A demo camera: a real camera shows the game')}>{t('Sample video')}</span>}
          {st.camera && <span className="inline-flex min-w-0 items-center gap-1.5 text-white/60"><Video className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{st.camera.name}</span></span>}
          {bar && <ScoreBarSwitch className="ml-auto" />}
          {!theatre && (
            <Link href={theatreHref} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 font-semibold text-white/80 hover:bg-white/10 hover:text-white">
              <Maximize2 className="size-4" aria-hidden /> {t('Theatre')}
            </Link>
          )}
        </div>
      </div>
      <VideoRefresh gameIds={[g.id]} />
    </section>
  );
}
