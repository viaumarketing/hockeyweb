'use client';
// The score bar over the watch page's live video, and the switch under the player that hides it
// (remembered in this browser). The bar repeats the score shown under the player, so screen
// readers skip it. It scales with the player: the same bar as the overlay page, smaller. Its words
// are in `locale`, else the page's language (the league layout's LocaleProvider; English without one).
import { cx } from '@/lib/cx';
import { translator, type Locale } from '@/lib/i18n';
import { useLocale } from '@/lib/i18n/client';
import { LiveBadge } from '../VideoPlayer';
import type { ScoreBarPayload } from './logic';
import { useScoreBarHidden } from './pref';
import { LiveScoreBar } from './ScoreBar';

export function ScoreBarOverlay({ initial, stateUrl, locale }: { initial: ScoreBarPayload; stateUrl: string; locale?: Locale }) {
  const page = useLocale();
  const [hidden] = useScoreBarHidden();
  if (hidden) return <LiveBadge />;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 @container">
      <div className="flex h-full w-full items-start justify-start p-[2.5cqw] text-[length:clamp(9px,1.25cqw,22px)]">
        <LiveScoreBar initial={initial} stateUrl={stateUrl} position="top-left" shots={false} locale={locale ?? page} />
      </div>
    </div>
  );
}

export function ScoreBarSwitch({ className, locale }: { className?: string; locale?: Locale }) {
  const page = useLocale();
  const [hidden, setHidden] = useScoreBarHidden();
  const t = translator(locale ?? page);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!hidden}
      onClick={() => setHidden(!hidden)}
      className={cx('inline-flex items-center gap-2 rounded-lg px-2 py-1 font-semibold text-white/80 hover:bg-white/10 hover:text-white', className)}
    >
      <span aria-hidden className={cx('inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors', hidden ? 'bg-white/25' : 'bg-emerald-400')}>
        <span className={cx('size-4 rounded-full bg-white shadow transition-transform', !hidden && 'translate-x-4')} />
      </span>
      {t('Score on the video')}
    </button>
  );
}
