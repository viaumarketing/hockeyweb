// The score bar of one game, for a browser source in OBS or vMix (1920×1080). ?pos= puts it in a
// corner (top-left, top-right, bottom-left, bottom-right) or at the top centre (top); ?shots=1
// adds the shots on goal. It keeps itself current while the game is on.
import { notFound } from 'next/navigation';
import { idOf, overlayLeague, scoreBarState } from '@/components/video/score-bar/data';
import { readFlag, readPosition } from '@/components/video/score-bar/logic';
import { LiveScoreBar, PLACE } from '@/components/video/score-bar/ScoreBar';
import { cx } from '@/lib/cx';
import { translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';

export default async function GameOverlay({ params, searchParams }: PageProps<'/overlay/[league]/[gameId]'>) {
  const [p, sp] = await Promise.all([params, searchParams]);
  const league = await overlayLeague(p.league);
  const id = idOf(p.gameId);
  const game = league && id ? await scoreBarState(league, id) : null;
  if (!league || !game) notFound();
  const pos = readPosition(sp.pos);
  // the bar speaks the league's language
  const locale = leagueLocale(league.settings);
  const t = translator(locale);
  return (
    <main lang={locale} className={cx('flex h-dvh w-full overflow-hidden p-[2.5vw] text-[length:1.25vw]', PLACE[pos])}>
      <h1 className="sr-only">{t('Score bar: {away} at {home}', { away: game.away.fullName, home: game.home.fullName })}</h1>
      <LiveScoreBar initial={{ serverNow: Date.now(), game }} stateUrl={`/overlay/${league.slug}/${game.id}/state`} position={pos} shots={readFlag(sp.shots)} locale={locale} />
    </main>
  );
}
