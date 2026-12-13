// A league's logo, or a badge with its abbreviation in its colours.
import { cx } from '@/lib/cx';
import { mediaUrl } from '@/lib/storage-url';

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
      className={cx('inline-flex shrink-0 items-center justify-center rounded-xl font-display font-extrabold tracking-tight ring-2 ring-inset ring-white/25', className)}
      style={{ width: size, height: size, background: league.secondaryColor || '#c8102e', color: '#fff', fontSize: size * (text.length > 3 ? 0.3 : 0.38) }}
    >
      {text}
    </span>
  );
}
