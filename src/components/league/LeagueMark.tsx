// A league's logo, or a badge with its abbreviation in its colours.
import { cx } from '@/lib/cx';
import { mediaUrl } from '@/lib/storage-url';
import { contrastText, safeColor } from '@/lib/text';

export function LeagueMark({ league, size = 40, className }: {
  league: { name: string; abbreviation?: string | null; shortName?: string | null; logoKey?: string | null; primaryColor?: string | null; secondaryColor?: string | null };
  size?: number;
  className?: string;
}) {
  const url = mediaUrl(league.logoKey);
  if (url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt="" width={size} height={size} className={cx('shrink-0 object-contain', className)} style={{ width: size, height: size }} />;
  }
  const text = (league.abbreviation || league.shortName || league.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase();
  return (
    <span
      aria-hidden
      className={cx('inline-flex shrink-0 items-center justify-center rounded-full font-display font-extrabold tracking-tight shadow-[inset_0_0_0_2px_rgb(255_255_255/0.85),inset_0_0_0_4px_rgb(0_0_0/0.18)]', className)}
      style={{ width: size, height: size, background: safeColor(league.secondaryColor, '#c8102e'), color: contrastText(safeColor(league.secondaryColor, '#c8102e')), fontSize: size * (text.length > 3 ? 0.28 : 0.36) }}
    >
      {text}
    </span>
  );
}
