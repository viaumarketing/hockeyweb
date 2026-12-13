import { BRAND, isSportnex } from '@/lib/brand';
import { cx } from '@/lib/cx';
import { PlatformMark } from './PlatformMark';

/**
 * The platform's logo, for dark backgrounds (the wordmark is white and red). `height` is the
 * image's height in pixels; the letters fill about nine tenths of it. A renamed platform gets its
 * icon and name instead.
 */
export function BrandLogo({ name, height = 36, className }: { name: string; height?: number; className?: string }) {
  if (isSportnex(name)) {
    const { src, width: w, height: h } = BRAND.logo;
    return (
      <img src={src} alt={name} width={Math.round((height * w) / h)} height={height}
        className={cx('block shrink-0', className)} />
    );
  }
  return (
    <span className={cx('flex items-center gap-2.5', className)}>
      <PlatformMark size={Math.round(height * 0.85)} />
      <span className="font-display text-xl font-extrabold uppercase tracking-wide">{name}</span>
    </span>
  );
}
