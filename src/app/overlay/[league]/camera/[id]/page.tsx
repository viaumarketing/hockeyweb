// The score bar that follows a camera, for the browser source of the encoder at its rink: the game
// under way, else the next one (from 3 hours before puck drop), else the one that just ended.
// Between games the page is empty. Same options as a game's bar: ?pos= and ?shots=1.
import { notFound } from 'next/navigation';
import { cameraGameId, idOf, overlayCamera, overlayLeague, scoreBarState } from '@/components/video/score-bar/data';
import { readFlag, readPosition } from '@/components/video/score-bar/logic';
import { LiveScoreBar, PLACE } from '@/components/video/score-bar/ScoreBar';
import { cx } from '@/lib/cx';
import { translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';

export default async function CameraOverlay({ params, searchParams }: PageProps<'/overlay/[league]/camera/[id]'>) {
  const [p, sp] = await Promise.all([params, searchParams]);
  const league = await overlayLeague(p.league);
  const id = idOf(p.id);
  const cam = league && id ? await overlayCamera(league, id) : null;
  if (!league || !cam) notFound();
  const gameId = await cameraGameId(league, cam);
  const game = gameId ? await scoreBarState(league, gameId) : null;
  const pos = readPosition(sp.pos);
  // the bar speaks the league's language
  const locale = leagueLocale(league.settings);
  const t = translator(locale);
  return (
    <main lang={locale} className={cx('flex h-dvh w-full overflow-hidden p-[2.5vw] text-[length:1.25vw]', PLACE[pos])}>
      <h1 className="sr-only">{t('Score bar: {camera}', { camera: cam.name })}</h1>
      <LiveScoreBar
        initial={{ serverNow: Date.now(), game }}
        stateUrl={`/overlay/${league.slug}/camera/${cam.id}/state`}
        position={pos}
        shots={readFlag(sp.shots)}
        follow={league.id}
        locale={locale}
      />
    </main>
  );
}
